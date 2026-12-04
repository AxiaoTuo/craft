use super::links::{targets, visible_text, LinkIndex};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::{BTreeMap, BTreeSet}, fs, io, path::{Component, Path, PathBuf}, time::UNIX_EPOCH};

pub const ZONES: [&str; 6] = ["00_Inbox","10_Sources","20_Knowledge","30_Me","40_Content","90_System"];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct Note {
    pub id: String,
    pub stem: String,
    pub zone: String,
    pub sub_zone: String,
    pub role: &'static str,
    pub title: String,
    pub note_type: String,
    pub status: String,
    pub tags: Vec<String>,
    pub summary: String,
    pub summary_is_fallback: bool,
    pub created: String,
    pub updated: String,
    pub aliases: Vec<String>,
    pub raw_sources: Vec<String>,
    pub raw_related: Vec<String>,
    pub outgoing: Vec<String>,
    pub incoming: Vec<String>,
    pub platforms: Vec<String>,
    pub angle: Option<String>,
    pub published_at: Option<String>,
    pub published_url: Option<String>,
    pub package_key: Option<String>,
    pub char_count: usize,
    pub is_untapped_goldmine: bool,
    pub content_hash: String,
    pub mtime_ms: i64,
    #[serde(skip)]
    pub body: String,
}

impl Note {
    pub fn is_knowledge(&self) -> bool {
        self.zone=="20_Knowledge" && matches!(self.sub_zone.as_str(),"concepts"|"playbooks"|"cases")
    }
    pub fn is_output(&self) -> bool {
        self.zone=="40_Content" || self.id.starts_with("30_Me/thoughts/")
    }
}

pub fn sha(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }

pub fn confined(root: &Path, rel: &str) -> io::Result<PathBuf> {
    let rel = Path::new(rel);
    if rel.as_os_str().is_empty() || rel.components().any(|c| !matches!(c,Component::Normal(_))) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput,"路径必须位于当前知识库"));
    }
    let absolute = root.join(rel).canonicalize()?;
    if !absolute.starts_with(root) {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied,"路径超出知识库"));
    }
    Ok(absolute)
}

#[derive(Default, PartialEq, Eq)]
pub struct Inventory {
    pub files: Fingerprints,
    pub folder_paths: BTreeSet<String>,
}

pub fn file_inventory(root: &Path) -> io::Result<Fingerprints> {
    Ok(inventory(root)?.files)
}

pub fn inventory(root: &Path) -> io::Result<Inventory> {
    fn walk(root: &Path, dir: &Path, result: &mut Inventory) -> io::Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry=entry?;
            let name=entry.file_name();
            let Some(name)=name.to_str() else { continue };
            if name.starts_with('.') || name=="__pycache__" { continue; }
            let path=entry.path();
            let kind=entry.file_type()?;
            let Some(rel)=path.strip_prefix(root).ok().and_then(Path::to_str) else { continue };
            if kind.is_dir() && (dir!=root || ZONES.contains(&name)) {
                result.folder_paths.insert(rel.into());
                walk(root,&path,result)?;
            } else if kind.is_file() && (dir!=root || path.extension().is_some_and(|e|e.eq_ignore_ascii_case("md"))) {
                let meta=entry.metadata()?;
                let stamp=meta.modified()?.duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
                result.files.insert(rel.into(),(stamp,meta.len()));
            }
        }
        Ok(())
    }
    let mut result=Inventory::default();
    walk(root,root,&mut result)?;
    Ok(result)
}

pub fn split_header(text: &str) -> Option<(&str,&str,&str,&str)> {
    let first=text.find('\n')?+1;
    if text[..first].trim_end_matches(['\n','\r'])!="---" { return None; }
    let mut at=first;
    for line in text[first..].split_inclusive('\n') {
        if line.trim_end_matches(['\n','\r'])=="---" {
            return Some((&text[..first],&text[first..at],line,&text[at+line.len()..]));
        }
        at+=line.len();
    }
    None
}

pub fn strip_comment(raw:&str) -> (&str,&str) {
    let mut quote=None;
    let mut escaped=false;
    let mut whitespace=true;
    for (at,c) in raw.char_indices() {
        if escaped { escaped=false; whitespace=false; continue; }
        match (quote,c) {
            (Some('"'),'\\') => escaped=true,
            (Some(q),v) if q==v => quote=None,
            (None,'"'|'\'') => quote=Some(c),
            (None,'#') if whitespace => return raw.split_at(at),
            _=>{}
        }
        whitespace=c.is_whitespace();
    }
    (raw,"")
}

fn unquote(raw:&str)->String {
    let raw=raw.trim();
    if raw.starts_with('"') && raw.ends_with('"') {
        if let Ok(value)=serde_json::from_str::<String>(raw) { return value; }
    }
    if raw.len()>=2 && ((raw.starts_with('"') && raw.ends_with('"')) || (raw.starts_with('\'') && raw.ends_with('\''))) {
        return raw[1..raw.len()-1].into();
    }
    raw.into()
}

fn parse_value(raw:&str)->Vec<String> {
    if raw.is_empty() { return vec![]; }
    if !raw.starts_with('[') || !raw.ends_with(']') { return vec![unquote(raw)]; }
    let inside=&raw[1..raw.len()-1];
    let mut quote=None;
    let mut escaped=false;
    let mut start=0;
    let mut items=Vec::new();
    for (at,c) in inside.char_indices() {
        if escaped { escaped=false; continue; }
        match (quote,c) {
            (Some('"'),'\\') => escaped=true,
            (Some(q),v) if q==v => quote=None,
            (None,'"'|'\'') => quote=Some(c),
            (None,',') => { items.push(unquote(&inside[start..at])); start=at+1; }
            _=>{}
        }
    }
    items.push(unquote(&inside[start..]));
    items.retain(|s|!s.is_empty());
    items
}

pub fn frontmatter(header:&str)->BTreeMap<&str,Vec<String>> {
    let mut fields:BTreeMap<&str,Vec<String>>=BTreeMap::new();
    let mut previous=None;
    for line in header.lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') { continue; }
        if let Some(value)=line.strip_prefix("- ") {
            if let Some(list)=previous.and_then(|k|fields.get_mut(k)) {
                let value=unquote(strip_comment(value).0);
                if !value.is_empty() { list.push(value); }
            }
        } else if let Some((name,value))=line.split_once(':') {
            let name=name.trim();
            let raw=strip_comment(value).0.trim();
            fields.insert(name,parse_value(raw));
            previous=raw.is_empty().then_some(name);
        }
    }
    fields
}

fn package_key(id:&str)->Option<String> {
    let parts:Vec<_>=id.split('/').collect();
    (parts.len()==4 && parts[0]=="40_Content" && matches!(parts[1],"drafts"|"published"))
        .then(|| parts[..3].join("/"))
}

fn parse_note(id:&str, bytes:&[u8], stamp:u128)->io::Result<Note> {
    let text=std::str::from_utf8(bytes).map_err(|err|io::Error::new(io::ErrorKind::InvalidData,err))?;
    let (header,body)=split_header(text).map(|(_,header,_,body)|(header,body)).unwrap_or(("",text));
    let fields=frontmatter(header);
    let scalar=|key| fields.get(key).and_then(|list|list.first()).filter(|s|!s.is_empty()).cloned();
    let list=|key| fields.get(key).cloned().unwrap_or_default();
    let stem=Path::new(id).file_stem().and_then(|s|s.to_str()).unwrap_or(id).to_string();
    let zone=id.split_once('/').map(|(p,_)|p).unwrap_or("root");
    let sub_zone=id.split('/').nth(1).filter(|s|!s.ends_with(".md")).unwrap_or("");
    let summary=scalar("summary");
    let cleaned=visible_text(body);
    let fallback=cleaned.split("\n\n").map(str::trim).find(|p|!p.is_empty() && !p.starts_with('#')).unwrap_or("").chars().take(160).collect();
    let is_context=id=="00_Home.md" || id=="90_System/catalog.md" || id.starts_with("30_Me/profile/") || id.starts_with("20_Knowledge/moc/");
    let mut char_count=0;
    let mut in_word=false;
    for c in cleaned.chars() {
        let cjk=matches!(c,'\u{3400}'..='\u{9fff}'|'\u{20000}'..='\u{323af}'|'\u{3040}'..='\u{30ff}'|'\u{ac00}'..='\u{d7af}');
        if cjk || (c.is_alphanumeric() && !in_word) { char_count+=1; }
        in_word=!cjk && c.is_alphanumeric();
    }
    Ok(Note{
        id:id.into(),stem:stem.clone(),zone:zone.into(),sub_zone:sub_zone.into(),role:if is_context{"context"}else{"content"},
        title:scalar("title").unwrap_or(stem),note_type:scalar("type").unwrap_or_default(),status:scalar("status").unwrap_or_default(),
        tags:list("tags"),summary_is_fallback:summary.is_none(),summary:summary.unwrap_or(fallback),
        created:scalar("created").unwrap_or_default(),updated:scalar("updated").unwrap_or_default(),aliases:list("aliases"),
        raw_sources:list("sources"),raw_related:list("related"),outgoing:vec![],incoming:vec![],platforms:list("platforms"),
        angle:scalar("angle"),published_at:scalar("published_at"),published_url:scalar("published_url"),package_key:package_key(id),
        char_count,is_untapped_goldmine:false,content_hash:sha(bytes),mtime_ms:(stamp/1_000_000) as i64,body:body.into()
    })
}

pub type Fingerprints=BTreeMap<String,(u128,u64)>;

pub fn scan(root:&Path, files:&Fingerprints, previous:Option<(&Fingerprints,&[Note])>)->io::Result<Vec<Note>> {
    let paths:Vec<_>=files.keys().cloned().collect();
    let lookup=LinkIndex::new(&paths);
    let old:BTreeMap<_,_>=previous.map(|(_,notes)|notes.iter().map(|n|(n.id.as_str(),n)).collect()).unwrap_or_default();
    let mut notes=Vec::new();
    for (id,&(stamp,_)) in files {
        if !id.to_ascii_lowercase().ends_with(".md") || matches!(id.as_str(),"AGENTS.md"|"CLAUDE.md") || id.starts_with("90_System/templates/") { continue; }
        let mut note=match previous.filter(|(inventory,_)|inventory.get(id)==files.get(id)).and_then(|_|old.get(id.as_str())) {
            Some(saved)=>(*saved).clone(),
            None=>parse_note(id,&fs::read(confined(root,id)?)?,stamp)?,
        };
        let cleaned=visible_text(&note.body);
        note.outgoing=std::iter::once(cleaned.as_str()).chain(note.raw_sources.iter().chain(&note.raw_related).map(String::as_str))
            .flat_map(targets).filter_map(|raw|lookup.resolve(id,raw)).map(str::to_owned).collect::<BTreeSet<_>>().into_iter().collect();
        note.incoming.clear();
        notes.push(note);
    }
    let mut incoming:BTreeMap<String,Vec<String>>=BTreeMap::new();
    for n in &notes {
        for dst in &n.outgoing { incoming.entry(dst.clone()).or_default().push(n.id.clone()); }
    }
    for n in &mut notes { n.incoming=incoming.remove(&n.id).unwrap_or_default(); }
    Ok(notes)
}
