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
    let headings: Vec<_> = visible.lines().filter_map(|line| {
        let (marker, title) = line.split_once(' ')?;
        (marker.len() <= 6 && !marker.is_empty() && marker.bytes().all(|byte| byte == b'#'))
            .then_some((marker.len(), title))
    }).enumerate().map(|(index, (level, title))| json!({"index": index, "title": title, "level": level})).collect();
    let backlinks:Vec<_>=index.notes.iter().filter(|src|note.incoming.contains(&src.id)).map(|src|{
        let visible=links::visible_text(&src.body);
        let cite=links::matches(&visible).find(|m|lookup.resolve(&src.id,m.target)==Some(id));
        json!({"noteId":src.id,"excerpt":cite.map(|found|excerpt(&src.body,found.raw,60)).unwrap_or_else(||src.summary.clone())})
    }).collect();
    let package=note.package_key.as_ref().and_then(|k|index.packages.iter().find(|p|&p.key==k));
    Ok(json!({"note":note,"body":note.body,"references":references,"outline":headings,"backlinks":backlinks,"package":package,"contentHash":note.content_hash}))
}
fn asset_url(id:&str)->String {
    format!("vault://localhost/{}",id.split('/').map(protocol::encode).collect::<Vec<_>>().join("/"))
}
