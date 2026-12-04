use super::{index,Runtime};
use chrono::{Local, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json,Value};
use std::{collections::{BTreeMap,HashSet},fs::{self,OpenOptions},io::Write,path::{Path,PathBuf}};

type Result<T>=std::result::Result<T,Value>;

fn failure(code:&str,message:impl std::fmt::Display)->Value {json!({"code":code,"message":message.to_string()})}

fn atomic(path:&Path,bytes:&[u8],expected:Option<&[u8]>)->Result<()> {
    let parent=path.parent().ok_or_else(||failure("INVALID_INPUT","无效路径"))?;
    let temp=parent.join(format!(".xtcraft-{}.tmp",uuid::Uuid::new_v4()));
    let operation=(||{
        let mut handle=OpenOptions::new().write(true).create_new(true).open(&temp)
            .map_err(|e|failure("IO",e))?;
        if let Some(original)=expected {
            let metadata=fs::symlink_metadata(path).map_err(|e|failure("STALE",e))?;
            if !metadata.is_file() {return Err(failure("STALE","文件类型已变更"));}
            handle.set_permissions(metadata.permissions()).map_err(|e|failure("IO",e))?;
            if fs::read(path).ok().as_deref()!=Some(original) {return Err(failure("STALE","文件已经被外部修改"));}
        }
        handle.write_all(bytes).and_then(|_|handle.sync_all()).map_err(|e|failure("IO",e))?;
        if let Some(expected)=expected {
            if fs::read(path).ok().as_deref()!=Some(expected) {return Err(failure("STALE","文件已经被外部修改"));}
            fs::rename(&temp,path).map_err(|e|failure("IO",e))?;
        } else {
            fs::hard_link(&temp,path).map_err(|e|failure(if e.kind()==std::io::ErrorKind::AlreadyExists{"STALE"}else{"IO"},e))?;
        }
        Ok(())
    })();
    let _=fs::remove_file(&temp);
    operation
}

fn scalar(value:&str)->String {serde_json::to_string(value).expect("string is serializable")}
fn valid_text(value:&str)->bool {!value.chars().any(char::is_control)}

#[derive(Clone)]
enum Field {
    Scalar(String),
    List(Vec<String>),
}

fn edit(text:&str,mut edits:BTreeMap<&str,Field>)->Result<String> {
    let (open,header,close,body)=index::split_header(text).ok_or_else(||failure("NO_FRONTMATTER","笔记没有可编辑的元数据"))?;
    let newline=if open.ends_with("\r\n"){"\r\n"}else{"\n"};
    let lines:Vec<_>=header.split_inclusive('\n').collect();
    let mut out=String::from(open);
    let mut i=0;
    fn append(out:&mut String,key:&str,value:Field,old:&str,comment:&str,nl:&str) {
        let emit=|out:&mut String,value:&str| {
            out.push_str(key);out.push(':');
            if !value.is_empty(){out.push(' ');out.push_str(value);}
            if !comment.is_empty(){out.push(' ');out.push_str(comment);}
            out.push_str(nl);
        };
        match value {
            Field::Scalar(raw)=>{
                let needs_quote=old.starts_with(['"','\''])||raw.is_empty()||raw.contains(": ")||raw.contains('#')||raw.starts_with(['"','\'','[','-'])||raw.trim()!=raw;
                let encoded=if needs_quote{scalar(&raw)}else{raw};
                emit(out,&encoded);
            }
            Field::List(items) if old.starts_with('[') || items.is_empty()=>{
                emit(out,&format!("[{}]",items.iter().map(|s|list_item(s)).collect::<Vec<_>>().join(", ")));
            }
            Field::List(items)=>{
                emit(out,"");
                for item in items {out.push_str("  - ");out.push_str(&list_item(&item));out.push_str(nl);}
            }
        }
    }
    while i<lines.len() {
        let line=lines[i];
        let field=(!line.starts_with(|c:char|c.is_whitespace()||c=='#')).then(||line.split_once(':')).flatten();
        if let Some((key,raw))=field {
            if key=="summary" && !header.lines().any(|line|line.starts_with("tags:")) {
                if let Some(tags)=edits.remove("tags"){append(&mut out,"tags",tags,"","",newline);}
            }
            if let Some(value)=edits.remove(key) {
                let (old,comment)=index::strip_comment(raw.trim_end_matches(['\r','\n']));
                let block_list=old.trim().is_empty() && matches!(value,Field::List(_));
                append(&mut out,key,value,old.trim(),comment,newline);
                i+=1;
                if block_list {
                    while i<lines.len() {
                        let follow=lines[i];
                        let trimmed=follow.trim();
                        if trimmed.is_empty() || trimmed.starts_with('#') {
                            out.push_str(follow);
                        } else if let Some(item)=trimmed.strip_prefix("- ") {
                            let (_,comment)=index::strip_comment(item);
                            if !comment.is_empty() {
                                let indent=follow.len()-follow.trim_start().len();
                                out.push_str(&follow[..indent]);
                                out.push_str(comment);
                                out.push_str(newline);
                            }
                        } else {break;}
                        i+=1;
                    }
                }
                continue;
            }
        }
        out.push_str(line);i+=1;
    }
    for (key,value) in edits {append(&mut out,key,value,"","",newline);}
    out.push_str(close);out.push_str(body);
    Ok(out)
}

fn list_item(s:&str)->String {
    if s.contains([',','[',']',':','#','"','\'','\\']) || s.starts_with('-') || s.trim()!=s {scalar(s)}else{s.into()}
}

struct Change {
    path:PathBuf,
    old:Option<Vec<u8>>,
    new:Vec<u8>,
}

fn transaction(runtime:&mut Runtime,root:&Path,changes:Vec<Change>,movement:Option<(&Path,&Path)>)->Result<()> {
    let baseline=if Utc::now().timestamp_millis()-runtime.index.health.ran_at>5000 {
        runtime.health(root,true)
    }else{runtime.index.health.clone()};
    if !baseline.validator_available {
        return Err(failure("VALIDATOR_UNAVAILABLE",baseline.reason.unwrap_or_else(||"无法校验".into())));
    }
    let known:HashSet<_>=baseline.issues.iter().filter(|i|i.severity=="error").collect();
    let mut committed=Vec::new();
    let mut moved=false;
    let mut validated=false;
    let operation=(||{
        for change in &changes {
            atomic(&change.path,&change.new,change.old.as_deref())?;
            committed.push(change);
        }
        if let Some((from,to))=movement {
            if to.exists(){return Err(failure("STALE","目标发布目录已存在"));}
            let folder=from.strip_prefix(root).map_err(|e|failure("INVALID_INPUT",e))?;
            let inventory=index::file_inventory(root).map_err(|e|failure("IO",e))?;
            let current:HashSet<PathBuf>=inventory.keys().filter(|id|Path::new(id).starts_with(folder)
                && id.to_ascii_lowercase().ends_with(".md")).map(|id|root.join(id)).collect();
            let expected:HashSet<_>=changes.iter().map(|change|change.path.clone()).collect();
            if current!=expected || changes.iter().any(|change|fs::read(&change.path).ok().as_deref()!=Some(&change.new)){
                return Err(failure("STALE","包内稿件已被外部修改"));
            }
            fs::rename(from,to).map_err(|e|failure("IO",e))?;
            moved=true;
        }
        validated=true;
        let after=runtime.health(root,false);
        if !after.validator_available {return Err(failure("VALIDATOR_UNAVAILABLE",after.reason.unwrap_or_default()));}
        let added:Vec<_>=after.issues.iter().filter(|i|i.severity=="error"&&!known.contains(i)).collect();
        if !added.is_empty() {return Err(json!({"code":"VALIDATION_REJECTED","message":"本次写入新增校验错误","issues":added}));}
        refresh(runtime,root)?;
        runtime.index.health=after;
        Ok(())
    })();
    if let Err(cause)=operation {
        let restored=(||{
            if moved {
                if let Some((from,to))=movement {
                    if from.exists(){return Err(failure("STALE","草稿目录已被外部重建"));}
                    fs::rename(to,from).map_err(|e|failure("IO",e))?;
                }
            }
            let mut conflicts=Vec::new();
            for change in committed.into_iter().rev() {
                let result=if let Some(old)=&change.old {
                    atomic(&change.path,old,Some(&change.new))
                } else if fs::read(&change.path).ok().as_deref()==Some(&change.new) {
                    fs::remove_file(&change.path).map_err(|e|failure("IO",e))
                } else {
                    Err(failure("STALE","新文件已被外部修改"))
                };
                if let Err(error)=result {
                    conflicts.push(json!({"path":change.path.strip_prefix(root).unwrap_or(&change.path),"error":error}));
                }
            }
            if validated {
                let restored=runtime.health(root,false);
                if !restored.validator_available {return Err(failure("VALIDATOR_UNAVAILABLE",restored.reason.unwrap_or_default()));}
                refresh(runtime,root)?;
                runtime.index.health=restored;
            }
            if !conflicts.is_empty() {
                return Err(json!({"code":"ROLLBACK_FAILED","conflicts":conflicts}));
            }
            Ok(())
        })();
        return match restored {
            Ok(())=>Err(cause),
            Err(rollback)=>Err(json!({"code":"ROLLBACK_FAILED","message":"写入失败，且无法完整恢复，请检查磁盘文件","cause":cause,"rollback":rollback})),
        };
    }
    Ok(())
}

fn refresh(runtime:&mut Runtime,root:&Path)->Result<()> {
    let inventory=index::inventory(root).map_err(|e|failure("IO",e))?;
    runtime.index.refresh(root,inventory).map_err(|e|failure("IO",e))?;
    Ok(())
}

fn source(runtime:&Runtime,id:&str)->Result<PathBuf> {
    if !runtime.index.notes.iter().any(|n|n.id==id) {
        return Err(failure("STALE","该笔记已移动或删除"));
    }
    let v=runtime.settings.mounted.as_ref().ok_or_else(||failure("INVALID_INPUT","知识库未挂载"))?;
    let p=index::confined(&v.root_path,id).map_err(|e|failure("STALE",e))?;
    if p!=v.root_path.join(id) || !p.is_file() {return Err(failure("INVALID_INPUT","笔记路径不可写"));}
    Ok(p)
}

fn expected(path:&Path,hash:&str)->Result<Vec<u8>> {
    let bytes=fs::read(path).map_err(|e|failure("STALE",e))?;
    if index::sha(&bytes)!=hash {return Err(failure("STALE","内容已经被外部修改，请载入最新版"));}
    Ok(bytes)
}

#[derive(Default,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Fields {
    status:Option<String>,
    tags:Option<Vec<String>>,
    summary:Option<String>,
}

pub fn update(runtime:&mut Runtime,vault_id:&str,note_id:&str,expected_hash:&str,fields:Fields)->Result<Value> {
    let root=runtime.mounted(vault_id).map_err(|e|failure("INVALID_INPUT",e))?.root_path.clone();
    if note_id=="90_System/catalog.md" {return Err(failure("INVALID_INPUT","自动目录由校验器维护"));}
    let inbox=note_id.starts_with("00_Inbox/");
    let mut edits=BTreeMap::new();
    if let Some(status)=fields.status {
        let allowed=if inbox {status=="inbox"} else {matches!(status.as_str(),"seed"|"evergreen"|"archived")};
        if !allowed {return Err(failure("INVALID_INPUT","状态不适用于此分区"));}
        edits.insert("status",Field::Scalar(status));
    }
    if let Some(tags)=fields.tags {
        if (!inbox && tags.is_empty()) || tags.iter().any(|s|s.trim().is_empty()||!valid_text(s)) {
            return Err(failure("INVALID_INPUT","标签无效"));
        }
        edits.insert("tags",Field::List(tags));
    }
    if let Some(summary)=fields.summary {
        if (!inbox && summary.trim().is_empty()) || !valid_text(&summary) {return Err(failure("INVALID_INPUT","摘要无效"));}
        edits.insert("summary",Field::Scalar(summary));
    }
    if edits.is_empty(){return Err(failure("INVALID_INPUT","没有要保存的字段"));}
    edits.insert("updated",Field::Scalar(today()));
    let path=source(runtime,note_id)?;
    let old=match expected(&path,expected_hash){
        Ok(old)=>old,
        Err(mut stale)=>{
            if refresh(runtime, &root).is_ok() {
                runtime.index.health = runtime.health(&root, true);
            }
            stale["note"]=json!(runtime.index.notes.iter().find(|n|n.id==note_id));
            return Err(stale);
        }
    };
    let new=edit(std::str::from_utf8(&old).map_err(|e|failure("INVALID_INPUT",e))?,edits)?.into_bytes();
    transaction(runtime,&root,vec![Change{path,old:Some(old),new}],None)?;
    super::reader::detail(&runtime.index,note_id).map_err(|e|failure("IO",e))
}

fn today()->String {Local::now().format("%Y-%m-%d").to_string()}

#[derive(Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Derived {
    kind:String,
    title:String,
    summary:String,
    tags:Vec<String>,
    related_note_ids:Vec<String>,
    angle:Option<String>,
    platforms:Option<Vec<String>>,
}
fn safe_name(title:&str)->String {
    title.chars().filter(|c|!c.is_control()&&!"/\\#|[]^:*?\"<>".contains(*c)).collect::<String>()
        .split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect()
}

fn unique_path(root:&Path,parent:&str,title:&str)->Result<(String,PathBuf)> {
    let name=safe_name(title);
    if name.is_empty(){return Err(failure("INVALID_INPUT","请输入有效标题"));}
    let folder=index::confined(root,parent).map_err(|e|failure("INVALID_INPUT",e))?;
    let inventory=index::file_inventory(root).map_err(|e|failure("IO",e))?;
    let known:HashSet<_>=inventory.keys().filter(|path|path.ends_with(".md")).filter_map(|path|Path::new(path).file_stem()).collect();
    let base=format!("{}-{name}",today());
    for suffix in 1..=1000 {
        let stem=if suffix==1 {base.clone()}else{format!("{base}-{suffix}")};
        if !known.contains(std::ffi::OsStr::new(&stem)) {
            let filename=format!("{stem}.md");
            return Ok((format!("{parent}/{filename}"),folder.join(filename)));
        }
    }
    Err(failure("INVALID_INPUT","同名笔记过多"))
}

fn template(root:&Path,kind:&str,title:&str)->Result<(String,String)> {
    if title.trim().is_empty() || !valid_text(title){return Err(failure("INVALID_INPUT","标题无效"));}
    let path=index::confined(root,&format!("90_System/templates/tpl-{kind}.md")).map_err(|e|failure("INVALID_INPUT",e))?;
    let template=fs::read_to_string(path).map_err(|e|failure("IO",e))?;
    Ok((template.replace("{{date}}",&today()),title.into()))
}

pub fn derived(runtime:&mut Runtime,vault_id:&str,input:Derived)->Result<Value> {
    let root=runtime.mounted(vault_id).map_err(|e|failure("INVALID_INPUT",e))?.root_path.clone();
    let parent=match input.kind.as_str(){"thought"=>"30_Me/thoughts","idea"=>"40_Content/ideas",_=>return Err(failure("INVALID_INPUT","未知派生类型"))};
    if input.summary.trim().is_empty() || !valid_text(&input.summary) || input.tags.is_empty() ||
        input.tags.iter().any(|t|t.trim().is_empty()||!valid_text(t)) || input.angle.as_ref().is_some_and(|a|!valid_text(a)) ||
        input.platforms.as_ref().is_some_and(|p|p.iter().any(|x|!matches!(x.as_str(),"wechat"|"xhs"))) {
        return Err(failure("INVALID_INPUT","请检查摘要、标签、角度和平台"));
    }
    let (template,title)=template(&root,&input.kind,&input.title)?;
    let mut related=Vec::new();
    for id in input.related_note_ids {
        source(runtime,&id)?;
        let note=runtime.index.notes.iter().find(|n|n.id==id).ok_or_else(||failure("STALE","找不到关联笔记"))?;
        let link=format!("[[{}]]",note.stem);
        if !related.contains(&link){related.push(link);}
    }
    let header=index::split_header(&template).ok_or_else(||failure("NO_FRONTMATTER","模板缺少 Frontmatter"))?.1;
    for link in index::frontmatter(header).get("related").into_iter().flatten() {
        if !related.contains(link){related.push(link.clone());}
    }
    let mut fields=BTreeMap::from([("title",Field::Scalar(title.clone())),("summary",Field::Scalar(input.summary)),("tags",Field::List(input.tags)),("related",Field::List(related))]);
    if input.kind=="idea" {
        if let Some(angle)=input.angle{fields.insert("angle",Field::Scalar(angle));}
        if let Some(platforms)=input.platforms{fields.insert("platforms",Field::List(platforms));}
    }
    let edited=edit(&template,fields)?;
    let (open,meta,close,body)=index::split_header(&edited).expect("edited template retains delimiters");
    let new=format!("{open}{meta}{close}{}",body.replace("{{title}}",&title)).into_bytes();
    let (id,path)=unique_path(&root,parent,&title)?;
    transaction(runtime,&root,vec![Change{path,old:None,new}],None)?;
    Ok(json!({"noteId":id}))
}

pub fn inbox(runtime:&mut Runtime,vault_id:&str,input:&str,tags:Vec<String>)->Result<Value> {
    let root=runtime.mounted(vault_id).map_err(|e|failure("INVALID_INPUT",e))?.root_path.clone();
    if input.trim().is_empty() || tags.iter().any(|t|t.trim().is_empty()||!valid_text(t)) {return Err(failure("INVALID_INPUT","请输入闪念及有效标签"));}
    let title:String=input.trim_start().lines().next().unwrap_or_default().chars().take(30).collect();
    let (template,title)=template(&root,"inbox",&title)?;
    let mut fields=BTreeMap::from([("title",Field::Scalar(title.clone()))]);
    if !tags.is_empty() {
        let mut all=vec!["待整理".into()];
        for tag in tags {if !all.contains(&tag){all.push(tag);}}
        fields.insert("tags",Field::List(all));
    }
    let edited=edit(&template,fields)?;
    let (open,header,close,body)=index::split_header(&edited).expect("edited template retains delimiters");
    let new=format!("{open}{header}{close}{}\n\n{input}\n",body.replace("{{title}}",&title).trim_end().trim_end_matches('-').trim_end()).into_bytes();
    let (id,path)=unique_path(&root,"00_Inbox",&title)?;
    transaction(runtime,&root,vec![Change{path,old:None,new}],None)?;
    Ok(json!({"noteId":id}))
}

pub fn publish(runtime:&mut Runtime,vault_id:&str,key:&str,hashes:BTreeMap<String,String>,date:&str,url:&str)->Result<Value> {
    let vault=runtime.mounted(vault_id).map_err(|e|failure("INVALID_INPUT",e))?.clone();
    let Some(stem)=key.strip_prefix("40_Content/drafts/").filter(|s|!s.contains('/')&&!s.is_empty()) else{return Err(failure("INVALID_INPUT","请选择草稿内容包"));};
    if NaiveDate::parse_from_str(date,"%Y-%m-%d").is_err() || crate::markdown::sanitize_link_url(url).is_none()
        || !(url.starts_with("https://") || url.starts_with("http://")) || !valid_text(url) {
        return Err(failure("INVALID_INPUT","发布日期或 URL 无效"));
    }
    let from=index::confined(&vault.root_path,key).map_err(|e|failure("STALE",e))?;
    let to=index::confined(&vault.root_path,"40_Content/published").map_err(|e|failure("INVALID_INPUT",e))?.join(stem);
    if to.exists(){return Err(failure("STALE","同名发布内容包已存在"));}
    let inventory=index::file_inventory(&vault.root_path).map_err(|e|failure("IO",e))?;
    let ids:Vec<_>=inventory.keys().filter(|id|id.starts_with(&format!("{key}/"))&&id.to_ascii_lowercase().ends_with(".md")).collect();
    if ids.is_empty() || ids.len()!=hashes.len() || !ids.iter().all(|id|hashes.contains_key(*id)) {
        return Err(failure("STALE","包内文件列表已变化"));
    }
    let mut changes=Vec::new();
    for id in &ids {
        let path=source(runtime,id)?;
        let old=expected(&path,&hashes[*id])?;
        let new=edit(std::str::from_utf8(&old).map_err(|e|failure("INVALID_INPUT",e))?,BTreeMap::from([
            ("type",Field::Scalar("published".into())),("status",Field::Scalar("evergreen".into())),
            ("published_at",Field::Scalar(date.into())),("published_url",Field::Scalar(url.into())),("updated",Field::Scalar(today())),
        ]))?.into_bytes();
        changes.push(Change{path,old:Some(old),new});
    }
    transaction(runtime,&vault.root_path,changes,Some((&from,&to)))?;
    Ok(json!({"moved":ids.into_iter().map(|id|(id,id.replacen("/drafts/","/published/",1))).collect::<BTreeMap<_,_>>() }))
}

pub fn text_error(value:Value)->String {
    value.as_str().map(str::to_owned).unwrap_or_else(||value.to_string())
}
