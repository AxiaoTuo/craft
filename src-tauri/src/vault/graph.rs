use super::index::Note;
use chrono::{Datelike, Local, Months, NaiveDate};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    pub from: String,
    pub to: String,
    pub kind: &'static str,
}

pub fn classify(notes: &mut [Note]) -> Vec<Edge> {
    let by_id: BTreeMap<_, _> = notes.iter().map(|n| (&n.id, n)).collect();
    let mut edges = BTreeSet::new();
    for note in notes.iter() {
        for id in &note.outgoing {
            let Some(target) = by_id.get(id) else { continue };
            let source = |n: &Note| n.zone == "10_Sources";
            let moc = |n: &Note| n.id.starts_with("20_Knowledge/moc/");
            let (from, to, kind) = if moc(note) && target.is_knowledge() {
                (note, *target, "moc_membership")
            } else if note.is_knowledge() && moc(target) {
                (*target, note, "moc_membership")
            } else if note.role == "context" || target.role == "context" {
                continue;
            } else if source(note) && target.is_knowledge() {
                (note, *target, "source_to_knowledge")
            } else if note.is_knowledge() && source(target) {
                (*target, note, "source_to_knowledge")
            } else if note.is_output() && target.is_knowledge() {
                (*target, note, "knowledge_to_output")
            } else if note.is_output() && source(target) {
                (*target, note, "source_to_output")
            } else if note.zone == target.zone && note.id != target.id {
                (note, *target, "peer_reference")
            } else { continue };
            edges.insert((from.id.clone(), to.id.clone(), kind));
        }
    }
    for note in notes {
        note.is_untapped_goldmine = note.is_knowledge() && note.status != "archived"
            && !edges.iter().any(|(from, _, kind)| from == &note.id && *kind == "knowledge_to_output");
    }
    edges.into_iter().map(|(from,to,kind)| Edge{from,to,kind}).collect()
}

#[derive(Clone, Default, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub key: String,
    pub stage: String,
    pub date: String,
    pub topic: String,
    pub wechat: Option<String>,
    pub xhs: Option<String>,
    pub assets: Vec<String>,
    pub idea: Option<String>,
    pub related_ideas: Vec<String>,
    pub notes: Vec<String>,
}

pub fn packages(notes: &[Note], paths: &[String]) -> Vec<Package> {
    let mut packages: BTreeMap<&str,Package> = BTreeMap::new();
    let ideas: Vec<_> = notes.iter().filter(|n|n.sub_zone=="ideas").collect();
    let lookup = super::links::LinkIndex::new(paths);
    for note in notes {
        let Some(key)=note.package_key.as_deref() else { continue };
        let p=packages.entry(key).or_insert_with(|| {
            let stem=key.rsplit('/').next().unwrap_or_default();
            let (date,topic)=split_date(stem);
            Package{key:key.into(),stage:key.split('/').nth(1).unwrap_or_default().into(),date:date.into(),topic:topic.into(),..Default::default()}
        });
        p.notes.push(note.id.clone());
        let name=note.stem.to_ascii_lowercase();
        if note.platforms.iter().any(|s|s=="wechat") || name.contains("wechat") || name.contains("公众号") {p.wechat=Some(note.id.clone());}
        if note.platforms.iter().any(|s|s=="xhs") || name.contains("xhs") || name.contains("小红书") {p.xhs=Some(note.id.clone());}
        for idea in &ideas {
            let linked = related_to(note, idea, &lookup) || related_to(idea, note, &lookup);
            let same_topic = p.topic == split_date(&idea.stem).1 || p.topic == split_date(&idea.title).1;
            if (linked || same_topic) && !p.related_ideas.contains(&idea.id) {
                p.related_ideas.push(idea.id.clone());
            }
        }
        p.idea = p.related_ideas.first().cloned();
    }
    for p in packages.values_mut() {
        let prefix=format!("{}/assets/",p.key);
        p.assets=paths.iter().filter(|path|path.starts_with(&prefix) && super::protocol::mime(path).is_some()).cloned().collect();
    }
    packages.into_values().collect()
}

fn related_to(from: &Note, target: &Note, lookup: &super::links::LinkIndex<'_>) -> bool {
    from.raw_related.iter().flat_map(|field| super::links::targets(field))
        .any(|raw| lookup.resolve(&from.id, raw) == Some(target.id.as_str()))
}

fn split_date(value:&str)->(&str,&str) {
    match (value.get(..10), value.get(10..)) {
        (Some(date),Some(tail)) if NaiveDate::parse_from_str(date,"%Y-%m-%d").is_ok() && tail.starts_with('-') => (date,&tail[1..]),
        _ => ("",value)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all="camelCase")]
pub struct QueueItem {
    pub note_id:String,
    pub days:i64,
    pub package_key:Option<String>,
    pub prompt:Option<String>,
}

#[derive(Clone,Default,Serialize)]
#[serde(rename_all="camelCase")]
pub struct Queues {
    pub inbox_pending:Vec<QueueItem>,
    pub untapped_goldmines:Vec<QueueItem>,
    pub ideas_to_draft:Vec<QueueItem>,
    pub packages_to_publish:Vec<QueueItem>,
    pub stale_seeds:Vec<QueueItem>,
}

pub fn queues(notes:&[Note],packages:&[Package],stale_days:u32)->Queues {
    let today=Local::now().date_naive();
    let since=|date:&str|NaiveDate::parse_from_str(date,"%Y-%m-%d").map(|d|(today-d).num_days().max(0)).unwrap_or_default();
    let item=|n:&Note,days,prompt|QueueItem{note_id:n.id.clone(),days,prompt,package_key:None};
    let mut queues=Queues::default();
    let mut gold:Vec<_>=notes.iter().filter(|n|n.is_untapped_goldmine).collect();
    gold.sort_by(|a,b|b.updated.cmp(&a.updated));
    queues.untapped_goldmines=gold.into_iter().map(|n|item(n,0,None)).collect();
    let mut ideas:Vec<_>=notes.iter().filter(|n|n.sub_zone=="ideas" && !packages.iter().any(|p|p.related_ideas.contains(&n.id))).collect();
    ideas.sort_by(|a,b|b.created.cmp(&a.created));
    let profiles:Vec<_>=notes.iter().filter(|n|n.sub_zone=="profile").map(|n|n.id.clone()).collect();
    for note in ideas {
        let mut references:BTreeSet<_>=profiles.iter().cloned().collect();
        for related in notes.iter().filter(|n|note.outgoing.contains(&n.id) && (n.is_knowledge() || n.zone=="10_Sources")) {
            references.insert(related.id.clone());
            for source in notes.iter().filter(|n|n.zone=="10_Sources" && (related.outgoing.contains(&n.id) || related.incoming.contains(&n.id))) {
                references.insert(source.id.clone());
            }
        }
        queues.ideas_to_draft.push(item(note,0,Some(format!("请以选题 {} 扩写公众号和小红书内容包。\n切入角度：{}\n参考：\n{}",note.id,note.angle.as_deref().unwrap_or("见选题笔记"),references.into_iter().collect::<Vec<_>>().join("\n")))));
    }
    for note in notes {
        if note.zone=="00_Inbox" && note.id.matches('/').count()==1 {
            queues.inbox_pending.push(item(note,since(&note.created),None));
        }
        let days=since(&note.updated);
        if note.role=="content" && note.status=="seed" && days>i64::from(stale_days) {
            queues.stale_seeds.push(item(note,days,None));
        }
    }
    queues.inbox_pending.sort_by_key(|n|std::cmp::Reverse(n.days));
    queues.stale_seeds.sort_by_key(|n|std::cmp::Reverse(n.days));
    let mut drafts:Vec<_>=packages.iter().filter(|p|p.stage=="drafts").collect();
    drafts.sort_by(|a,b|a.date.cmp(&b.date));
    queues.packages_to_publish=drafts.into_iter().filter_map(|p|Some(QueueItem{
        note_id:p.wechat.as_ref().or(p.xhs.as_ref()).or(p.notes.first())?.clone(),days:since(&p.date),package_key:Some(p.key.clone()),prompt:None
    })).collect();
    queues
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all="camelCase")]
pub struct Trend {
    pub month:String,
    pub sources_added:u32,
    pub knowledge_added:u32,
    pub thoughts_added:u32,
    pub published:u32,
}

pub fn trends(notes:&[Note],today:NaiveDate)->Vec<Trend> {
    let month=today.with_day(1).unwrap_or(today);
    let mut trends:BTreeMap<_,_>=(0..12).filter_map(|i|month.checked_sub_months(Months::new(i)))
        .map(|d|{let m=d.format("%Y-%m").to_string();(m.clone(),Trend{month:m,..Default::default()})}).collect();
    let to_month=|s:&str|NaiveDate::parse_from_str(s,"%Y-%m-%d").ok().map(|d|d.format("%Y-%m").to_string());
    let mut published=BTreeMap::new();
    for note in notes {
        if let Some(point)=to_month(&note.created).and_then(|m|trends.get_mut(&m)) {
            if matches!(note.zone.as_str(),"00_Inbox"|"10_Sources") {point.sources_added+=1;}
            if note.is_knowledge() {point.knowledge_added+=1;}
            if note.sub_zone=="thoughts" {point.thoughts_added+=1;}
        }
        if let Some((key,month))=note.package_key.as_deref().filter(|k|k.starts_with("40_Content/published/"))
            .zip(note.published_at.as_deref().and_then(to_month)) {
            published.entry(key).and_modify(|existing:&mut String|{if month<*existing {*existing=month.clone();}}).or_insert(month);
        }
    }
    for month in published.values() {if let Some(point)=trends.get_mut(month) {point.published+=1;}}
    trends.into_values().collect()
}
