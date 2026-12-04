mod graph;
mod health;
mod index;
mod links;
mod protocol;
mod reader;
mod writer;
pub mod runner;

use chrono::{Local, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, BTreeSet}, fs, path::{Path, PathBuf}, process::Command, sync::{Arc, Mutex, MutexGuard}, time::{Duration, Instant}};
use tauri::{Emitter, Manager, State};

const VAULT_ID: &str="vault-blog-notes";
const DEFAULT_PATH:&str="/Users/axiaotuo/AIProjects/Blog-Notes";

#[derive(Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct MountedVault {
    id:String,
    name:String,
    root_path:PathBuf,
    obsidian_vault_name:String,
    stale_days:u32,
}

#[derive(Clone,Default,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
struct Settings {
    mounted:Option<MountedVault>,
    #[serde(default)]
    tools:runner::ToolPaths,
}

#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct Snapshot<'a> {
    vault:&'a MountedVault,
    notes:&'a [index::Note],
    folder_paths:&'a BTreeSet<String>,
    edges:&'a [graph::Edge],
    packages:&'a [graph::Package],
    zone_counts:BTreeMap<&'a str,usize>,
    tag_tree:BTreeMap<&'a str,usize>,
    queues:graph::Queues,
    trend:Vec<graph::Trend>,
    health:&'a health::Health,
    generated_at:i64,
}

#[derive(Default)]
struct Index {
    files:index::Fingerprints,
    folder_paths:BTreeSet<String>,
    notes:Vec<index::Note>,
    edges:Vec<graph::Edge>,
    packages:Vec<graph::Package>,
    health:health::Health,
    generated_at:i64,
}

impl Index {
    fn refresh(&mut self,root:&Path,inventory:index::Inventory)->Result<Vec<String>,String> {
        let index::Inventory { files, folder_paths } = inventory;
        let prev=&self.files;
        let changed=files.keys().chain(prev.keys()).filter(|k|files.get(*k)!=prev.get(*k)).cloned()
            .collect::<std::collections::BTreeSet<_>>().into_iter().collect();
        let mut notes=index::scan(root,&files,Some((&self.files,&self.notes))).map_err(error)?;
        self.edges=graph::classify(&mut notes);
        self.packages=graph::packages(&notes,&files.keys().cloned().collect::<Vec<_>>());
        self.files=files;
        self.folder_paths=folder_paths;
        self.notes=notes;
        self.generated_at=Utc::now().timestamp_millis();
        Ok(changed)
    }

    fn snapshot(&self,vault:&MountedVault)->Value {
        let mut zone_counts=index::ZONES.iter().map(|zone|(*zone,0)).collect::<BTreeMap<_,_>>();
        let mut tag_tree=BTreeMap::new();
        for note in &self.notes {
            if note.id!="90_System/catalog.md" {
                *zone_counts.entry(&note.zone).or_default()+=1;
            }
            for tag in &note.tags {*tag_tree.entry(tag.as_str()).or_default()+=1;}
        }
        json!(Snapshot{vault,notes:&self.notes,folder_paths:&self.folder_paths,edges:&self.edges,packages:&self.packages,zone_counts,tag_tree,
            queues:graph::queues(&self.notes,&self.packages,vault.stale_days),
            trend:graph::trends(&self.notes,Local::now().date_naive()),health:&self.health,generated_at:self.generated_at})
    }
}

struct Runtime {
    config:PathBuf,
    settings:Settings,
    index:Index,
    login_path:String,
    capture:Option<runner::ActiveCapture>,
}

impl Runtime {
    fn load(config:PathBuf)->Result<Self,String> {
        let settings=match fs::read(&config) {
            Ok(bytes)=>serde_json::from_slice(&bytes).map_err(error)?,
            Err(err) if err.kind()==std::io::ErrorKind::NotFound=>{
                let settings=Settings{mounted:profile(Path::new(DEFAULT_PATH)).ok(),..Settings::default()};
                Self::save(&config,&settings)?;
                settings
            }
            Err(err)=>return Err(error(err)),
        };
        Ok(Self{config,settings,index:Index::default(),login_path:fallback_path(),capture:None})
    }

    fn save(path:&Path,settings:&Settings)->Result<(),String> {
        let bytes=serde_json::to_vec_pretty(settings).map_err(error)?;
        let temp=path.with_extension(format!("{}.tmp",uuid::Uuid::new_v4()));
        fs::write(&temp,bytes).map_err(error)?;
        if let Err(err)=fs::rename(&temp,path) {let _=fs::remove_file(temp);return Err(error(err));}
        Ok(())
    }

    fn mounted(&self,id:&str)->Result<&MountedVault,String> {
        self.settings.mounted.as_ref().filter(|v|v.id==id).ok_or_else(||"该知识库已卸载".into())
    }

    fn health(&self,root:&Path,check:bool)->health::Health {
        health::run(root,&self.login_path,self.settings.tools.python(),check)
    }
}

#[derive(Clone)]
pub struct VaultState(Arc<Mutex<Runtime>>);

fn error(err:impl std::fmt::Display)->String {err.to_string()}

fn profile(root:&Path)->Result<MountedVault,String> {
    let expanded=if let Ok(tail)=root.strip_prefix("~") {
        PathBuf::from(std::env::var_os("HOME").ok_or("无法确定用户目录")?).join(tail)
    }else{root.into()};
    let root_path=expanded.canonicalize().map_err(error)?;
    if !index::confined(&root_path,health::VALIDATOR).is_ok_and(|path|path.is_file()) {
        return Err("请选择包含 Blog-Notes 校验脚本的六区知识库".into());
    }
    let obsidian_vault_name=root_path.file_name().and_then(|s|s.to_str()).unwrap_or("Blog-Notes").into();
    Ok(MountedVault{id:VAULT_ID.into(),name:"Blog-Notes".into(),root_path,obsidian_vault_name,stale_days:14})
}

fn fallback_path()->String {
    let home=std::env::var("HOME").unwrap_or_default();
    format!("/opt/homebrew/bin:/usr/local/bin:{home}/.local/bin:/usr/bin:/bin")
}

impl VaultState {
    pub fn new(config:PathBuf)->Self {
        let runtime=Runtime::load(config.clone()).unwrap_or_else(|err|{
            eprintln!("无法载入 Vault 配置：{err}");
            Runtime{config,settings:Settings::default(),index:Index::default(),login_path:fallback_path(),capture:None}
        });
        Self(Arc::new(Mutex::new(runtime)))
    }

    fn lock(&self)->Result<MutexGuard<'_,Runtime>,String> {
        self.0.lock().map_err(|_|"知识库状态不可用".into())
    }

    pub fn start(&self,app:tauri::AppHandle) {
        let state=self.clone();
        std::thread::spawn(move || {
            let mut command=Command::new("/bin/zsh");
            command.args(["-lic","printf '\\n__XT_PATH__%s\\n' \"$PATH\""]);
            if let Ok(output)=health::output_timeout(command,Duration::from_secs(3)) {
                let output=String::from_utf8_lossy(&output.stdout);
                if let Some(path)=output.lines().rev().find_map(|l|l.strip_prefix("__XT_PATH__")).filter(|p|!p.is_empty()) {
                    if let Ok(mut runtime)=state.lock(){runtime.login_path=path.into();}
                }
            }
            watcher(state,app);
        });
    }
}

fn watcher(state:VaultState,app:tauri::AppHandle) {
    let mut last_scan=Instant::now()-Duration::from_secs(10);
    let mut last_focused=Instant::now();
    let mut was_focused=true;
    let mut pending=None;
    loop {
        std::thread::sleep(Duration::from_millis(200));
        let Some(window)=app.get_webview_window("main") else {break;};
        let focused=window.is_focused().unwrap_or_default();
        if focused {last_focused=Instant::now();}
        let tick=if last_focused.elapsed()>Duration::from_secs(300){10}else{2};
        let force=focused && !was_focused;
        was_focused=focused;
        if !force && pending.is_none() && last_scan.elapsed()<Duration::from_secs(tick) {continue;}
        last_scan=Instant::now();
        let Ok(mut runtime)=state.lock() else{break;};
        if runtime.capture.is_some() {continue;}
        let Some(vault)=runtime.settings.mounted.clone() else {pending=None;continue;};
        let Ok(inventory)=index::inventory(&vault.root_path) else {pending=None;continue;};
        if inventory.files==runtime.index.files && inventory.folder_paths==runtime.index.folder_paths
            && runtime.index.health.ran_at!=0 {pending=None;continue;}
        if !force && runtime.index.generated_at!=0 {
            match &pending {
                Some((root,previous,since)) if root==&vault.root_path && previous==&inventory=>{
                    if Instant::elapsed(since)<Duration::from_millis(800) {continue;}
                }
                _=>{pending=Some((vault.root_path,inventory,Instant::now()));continue;}
            }
        }
        pending=None;
        let Ok(changed)=runtime.index.refresh(&vault.root_path,inventory) else{continue;};
        let old=runtime.index.health.clone();
        runtime.index.health=runtime.health(&vault.root_path,true);
        let payload=json!({"vaultId":vault.id,"changedIds":changed,"healthChanged":old!=runtime.index.health});
        drop(runtime);
        let _=app.emit("vault:changed",payload);
    }
}

async fn access<T:Send+'static>(state:State<'_,VaultState>,action:impl FnOnce(&mut Runtime)->Result<T,String>+Send+'static)->Result<T,String> {
    let state=state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {let mut runtime=state.lock()?;action(&mut runtime)}).await.map_err(error)?
}

#[tauri::command]
pub async fn get_mounted_vaults(state:State<'_,VaultState>)->Result<Vec<MountedVault>,String> {
    access(state,|r|Ok(r.settings.mounted.iter().cloned().collect())).await
}

#[tauri::command]
pub async fn mount_local_vault(state:State<'_,VaultState>,root_path:PathBuf)->Result<Value,String> {
    access(state,move|r|{
        if r.capture.is_some(){return Err("请先结束当前采集任务".into());}
        let v=profile(&root_path)?;
        let mut index=Index::default();
        index.refresh(&v.root_path,index::inventory(&v.root_path).map_err(error)?)?;
        let settings=Settings{mounted:Some(v.clone()),..r.settings.clone()};
        Runtime::save(&r.config,&settings)?;
        r.settings=settings;r.index=index;
        Ok(r.index.snapshot(&v))
    }).await
}

#[tauri::command]
pub async fn unmount_local_vault(state:State<'_,VaultState>,vault_id:String)->Result<(),String> {
    access(state,move|r|{
        r.mounted(&vault_id)?;
        if r.capture.is_some(){return Err("请先结束当前采集任务".into());}
        let settings=Settings{mounted:None,..r.settings.clone()};
        Runtime::save(&r.config,&settings)?;
        r.settings=settings;r.index=Index::default();
        Ok(())
    }).await
}

#[tauri::command]
pub async fn get_vault_snapshot(state:State<'_,VaultState>,vault_id:String)->Result<Value,String> {
    access(state,move|r|{
        let v=r.mounted(&vault_id)?.clone();
        if r.index.generated_at==0 {r.index.refresh(&v.root_path,index::inventory(&v.root_path).map_err(error)?)?;}
        Ok(r.index.snapshot(&v))
    }).await
}

#[tauri::command]
pub async fn get_vault_health(state:State<'_,VaultState>,vault_id:String,refresh:Option<bool>)->Result<health::Health,String> {
    access(state,move|r|{
        let root=r.mounted(&vault_id)?.root_path.clone();
        if refresh==Some(true) || r.index.health.ran_at==0 {r.index.health=r.health(&root,true);}
        Ok(r.index.health.clone())
    }).await
}

#[tauri::command]
pub async fn get_vault_note_detail(state:State<'_,VaultState>,vault_id:String,note_id:String)->Result<Value,String> {
    access(state,move|r|{r.mounted(&vault_id)?;reader::detail(&r.index,&note_id)}).await
}

#[tauri::command]
pub async fn search_vault(state:State<'_,VaultState>,vault_id:String,query:String,limit:Option<usize>)->Result<Vec<Value>,String> {
    access(state,move|r|{
        r.mounted(&vault_id)?;
        let query=query.trim().to_lowercase();
        if query.is_empty(){return Ok(vec![]);}
        let mut results:Vec<_>=r.index.notes.iter().filter_map(|n|{
            if n.title.to_lowercase().contains(&query) {return Some((0,n,n.summary.clone()));}
            if n.summary.to_lowercase().contains(&query)|| n.tags.iter().any(|t|t.to_lowercase().contains(&query)){return Some((1,n,n.summary.clone()));}
            let line=n.body.lines().find(|line|line.to_lowercase().contains(&query))?;
            Some((2,n,reader::excerpt(line,&query,60)))
        }).collect();
        results.sort_by(|a,b|a.0.cmp(&b.0).then_with(||b.1.updated.cmp(&a.1.updated)));
        Ok(results.into_iter().take(limit.unwrap_or(30).min(100)).map(|(_,note,snippet)|json!({"note":note,"snippet":snippet})).collect())
    }).await
}

fn editors()->Vec<(&'static str,&'static str)> {
    let user=std::env::var_os("HOME").map(|p|PathBuf::from(p).join("Applications"));
    let mut editors=vec![("finder","Finder")];
    for (id,name) in [("obsidian","Obsidian"),("antigravity","Antigravity"),("vscode","Visual Studio Code"),("cursor","Cursor")] {
        let bundle=format!("{name}.app");
        if Path::new("/Applications").join(&bundle).is_dir() || user.as_ref().is_some_and(|u|u.join(bundle).is_dir()) {
            editors.push((id,name));
        }
    }
    editors
}
#[tauri::command]
pub fn list_external_editors()->Vec<Value> {
    editors().into_iter().map(|(id,name)|json!({"id":id,"name":name})).collect()
}
#[tauri::command]
pub async fn open_vault_path_external(state:State<'_,VaultState>,vault_id:String,rel_path:String,editor_id:String)->Result<(),String> {
    access(state,move|r|{
        let vault=r.mounted(&vault_id)?;
        let path=index::confined(&vault.root_path,&rel_path).map_err(error)?;
        let (_,name)=editors().into_iter().find(|(id,_)|*id==editor_id).ok_or("未找到此编辑器")?;
        let mut command=Command::new("open");
        match editor_id.as_str(){
            "finder"=>{command.arg("-R").arg(path);}
            "obsidian"=>{command.arg(format!("obsidian://open?vault={}&file={}",protocol::encode(&vault.obsidian_vault_name),protocol::encode(&rel_path)));}
            _=>{command.args(["-a",name]).arg(path);}
        }
        let output=health::output_timeout(command,Duration::from_secs(5)).map_err(error)?;
        if output.status.success(){Ok(())}else{Err(String::from_utf8_lossy(&output.stderr).trim().into())}
    }).await
}

pub fn resource(app:&tauri::AppHandle,uri:&tauri::http::Uri)->tauri::http::Response<Vec<u8>> {
    let data=(||{
        if uri.host()!=Some("localhost"){return None;}
        let rel=protocol::decode(uri.path().strip_prefix('/')?)?;
        let root=app.try_state::<VaultState>()?.lock().ok()?.settings.mounted.as_ref()?.root_path.clone();
        protocol::read(&root,&rel)
    })();
    let response=tauri::http::Response::builder();
    match data {
        Some((mime,bytes))=>response.header("Content-Type",mime).header("Cache-Control","no-cache").header("X-Content-Type-Options","nosniff").body(bytes),
        None=>response.status(404).body(Vec::new()),
    }.expect("valid resource response")
}

async fn write_command(state:State<'_,VaultState>,app:tauri::AppHandle,vault_id:String,action:impl FnOnce(&mut Runtime,&str)->Result<Value,Value>+Send+'static)->Result<Value,Value> {
    let id=vault_id.clone();
    let result=access(state,move|runtime|{
        if runtime.capture.is_some(){return Err("请先结束当前采集任务".into());}
        action(runtime,&id).map_err(writer::text_error)
    }).await;
    match result {
        Ok(value)=>{
            let _=app.emit("vault:changed",json!({"vaultId":vault_id,"changedIds":[],"healthChanged":true}));
            Ok(value)
        }
        Err(error)=>Err(serde_json::from_str(&error).unwrap_or_else(|_|json!({"code":"IO","message":error}))),
    }
}
#[tauri::command]
pub async fn update_vault_frontmatter(state:State<'_,VaultState>,app:tauri::AppHandle,vault_id:String,note_id:String,expected_hash:String,
  status:Option<String>,tags:Option<Vec<String>>,summary:Option<String>)->Result<Value,Value> {
    let fields=serde_json::from_value(json!({"status":status,"tags":tags,"summary":summary})).expect("typed fields");
    write_command(state,app,vault_id,move|r,id|writer::update(r,id,&note_id,&expected_hash,fields)).await
}
#[tauri::command]
pub async fn create_vault_derived_note(state:State<'_,VaultState>,app:tauri::AppHandle,vault_id:String,kind:String,title:String,summary:String,
  tags:Vec<String>,related_note_ids:Vec<String>,angle:Option<String>,platforms:Option<Vec<String>>)->Result<Value,Value> {
    let input=serde_json::from_value(json!({"kind":kind,"title":title,"summary":summary,"tags":tags,"relatedNoteIds":related_note_ids,"angle":angle,"platforms":platforms})).expect("typed input");
    write_command(state,app,vault_id,move|r,id|writer::derived(r,id,input)).await
}
#[tauri::command]
pub async fn mark_package_published(state:State<'_,VaultState>,app:tauri::AppHandle,vault_id:String,package_key:String,expected_hashes:BTreeMap<String,String>,
    published_at:String,published_url:String)->Result<Value,Value> {
    write_command(state,app,vault_id,move|r,id|writer::publish(r,id,&package_key,expected_hashes,&published_at,&published_url)).await
}

#[cfg(test)]
mod tests;
