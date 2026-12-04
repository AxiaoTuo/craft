use super::{links::{self,LinkIndex},protocol,Index};
use serde_json::{json,Value};

pub fn excerpt(text:&str,query:&str,len:usize)->String {
    let lower=text.to_lowercase();
    let at=lower.find(&query.to_lowercase()).map(|i|lower[..i].chars().count()).unwrap_or(0);
    let start=at.saturating_sub(len);
    let total=at+query.chars().count()+len;
    format!("{}{}{}",if start>0{"…"}else{""},text.chars().skip(start).take(total.saturating_sub(start)).collect::<String>(),
        if text.chars().count()>total{"…"}else{""})
}

pub fn detail(index:&Index,id:&str)->Result<Value,String> {
    let note=index.notes.iter().find(|n|n.id==id).ok_or("文件已移动或删除")?;
    let paths:Vec<_>=index.files.keys().cloned().collect();
    let lookup=LinkIndex::new(&paths);
    let mut references=Vec::new();
    let visible=links::visible_text(&note.body);
    for capture in links::matches(&visible) {
        let raw=capture.target;
        let (anchor,alias)=raw.split_once('|').map(|(left,right)|(left,Some(right))).unwrap_or((raw,None));
        let (stem,heading)=anchor.split_once('#').map(|(left,right)|(left,Some(right))).unwrap_or((anchor,None));
        let target=lookup.resolve(id,raw).or_else(||(stem.trim().is_empty() && heading.is_some()).then_some(id));
        references.push(json!({"raw":capture.raw,"name":alias.unwrap_or(anchor),"noteId":target.filter(|p|p.to_ascii_lowercase().ends_with(".md")),
            "heading":heading,"asset":target.filter(|p|protocol::mime(p).is_some()).map(asset_url)}));
    }
    let blocks: Vec<_> = crate::markdown::parse_markdown_with_images(
        &note.body, None, &|line| resolved_image(line, &lookup, id),
    ).into_iter().map(|spec| block(spec, &lookup, id)).collect();
    let mut headings=Vec::new();
    for (i,block) in blocks.iter().enumerate() {
        if block["type"]=="heading" { headings.push(json!({"index":i,"title":block["content"]["text"],"level":match block["style"]["hierarchy"].as_str(){Some("title")=>1,Some("subtitle")=>2,_=>3}})); }
    }
    let backlinks:Vec<_>=index.notes.iter().filter(|src|note.incoming.contains(&src.id)).map(|src|{
        let visible=links::visible_text(&src.body);
        let cite=links::matches(&visible).find(|m|lookup.resolve(&src.id,m.target)==Some(id));
        json!({"noteId":src.id,"excerpt":cite.map(|found|excerpt(&src.body,found.raw,60)).unwrap_or_else(||src.summary.clone())})
    }).collect();
    let package=note.package_key.as_ref().and_then(|k|index.packages.iter().find(|p|&p.key==k));
    Ok(json!({"note":note,"body":note.body,"blocks":blocks,"references":references,"outline":headings,"backlinks":backlinks,"package":package,"contentHash":note.content_hash}))
}
fn resolved_image(line: &str, lookup: &LinkIndex<'_>, id: &str) -> Option<crate::markdown::ResolvedMarkdownImage> {
    let embed = links::matches(line).next()?;
    if embed.raw != line || !line.starts_with("![[") {
        return None;
    }
    let path = lookup.resolve(id, embed.target)?;
    if !protocol::mime(path).is_some_and(|mime| mime.starts_with("image/")) {
        return None;
    }
    let option = embed.target.split_once('|').map(|(_, value)| value.trim()).unwrap_or("");
    let width = option.parse::<u32>().ok().filter(|width| *width > 0);
    let alt = if width.is_some() { "" } else { option };
    Some((alt.to_owned(), asset_url(path), width))
}

fn block(mut b:crate::markdown::ParsedBlockSpec,lookup:&LinkIndex<'_>,id:&str)->Value {
    if b.block_type=="image" {
        let raw=b.content["imageSrc"].as_str().unwrap_or_default();
        let src=if raw.starts_with("https://") || raw.starts_with("http://") || raw.starts_with("vault://localhost/"){raw.to_owned()}
        else {
            protocol::decode(raw).and_then(|path|lookup.resolve(id,&path))
                .filter(|path|protocol::mime(path).is_some_and(|mime|mime.starts_with("image/")))
                .map(asset_url).unwrap_or_default()
        };
        b.content["imageSrc"]=json!(src);
    }
    json!({"type":b.block_type,"content":b.content,"style":b.style,"children":b.children.into_iter().map(|child|block(child,lookup,id)).collect::<Vec<_>>()})
}
fn asset_url(id:&str)->String {
    format!("vault://localhost/{}",id.split('/').map(protocol::encode).collect::<Vec<_>>().join("/"))
}
