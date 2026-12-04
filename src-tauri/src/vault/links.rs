use std::{collections::HashMap, path::Path};

/// Python 的校验器先移除两类围栏，再移除单反引号代码。
pub fn visible_text(body: &str) -> String {
    let mut without_fences = String::with_capacity(body.len());
    let mut rest = body;
    while let Some((start, end)) = ["```", "~~~"].into_iter().filter_map(|marker| {
        let start = rest.find(marker)?;
        let after = start + marker.len();
        let end = after + rest[after..].find(marker)? + marker.len();
        Some((start, end))
    }).min() {
        without_fences.push_str(&rest[..start]);
        rest = &rest[end..];
    }
    without_fences.push_str(rest);

    let mut out = String::with_capacity(without_fences.len());
    let mut rest = without_fences.as_str();
    while let Some(start) = rest.find('`') {
        let after = &rest[start + 1..];
        match after.find(['`', '\n']) {
            Some(end) if end > 0 && after.as_bytes()[end] == b'`' => {
                out.push_str(&rest[..start]);
                rest = &after[end + 1..];
            }
            _ => {
                out.push_str(&rest[..start + 1]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

pub struct WikiMatch<'a> {
    pub raw: &'a str,
    pub target: &'a str,
}

pub fn matches(text: &str) -> impl Iterator<Item = WikiMatch<'_>> {
    let mut rest = text;
    std::iter::from_fn(move || loop {
        let start = rest.find("[[")?;
        let after = &rest[start + 2..];
        let bound = after.find(['[', ']', '\n']);
        if let Some(end) = bound.filter(|&end| end > 0 && after[end..].starts_with("]]")) {
            let raw_start = start - usize::from(start > 0 && rest.as_bytes()[start - 1] == b'!');
            let raw_end = start + 2 + end + 2;
            let found = WikiMatch { raw: &rest[raw_start..raw_end], target: &after[..end] };
            rest = &rest[raw_end..];
            return Some(found);
        }
        rest = &rest[start + 1..];
    })
}

pub fn targets(text: &str) -> impl Iterator<Item = &str> {
    matches(text).map(|found| found.target)
}

pub struct LinkIndex<'a> {
    paths: HashMap<&'a str, &'a str>,
    stems: HashMap<&'a str, &'a str>,
    names: HashMap<&'a str, &'a str>,
}

impl<'a> LinkIndex<'a> {
    pub fn new(files: &'a [String]) -> Self {
        let mut index = Self {
            paths: HashMap::new(),
            stems: HashMap::new(),
            names: HashMap::new(),
        };
        for path in files.iter().map(String::as_str) {
            let file = Path::new(path);
            index.paths.insert(path, path);
            if let Some(name) = file.file_name().and_then(|name| name.to_str()) {
                index.names.entry(name).or_insert(path);
            }
            if file.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("md")) {
                index.paths.insert(&path[..path.len() - 3], path);
                if let Some(stem) = file.file_stem().and_then(|stem| stem.to_str()) {
                    index.stems.entry(stem).or_insert(path);
                }
            }
        }
        index
    }

    pub fn resolve(&self, from: &str, raw: &str) -> Option<&'a str> {
        let target = raw.split('|').next()?.trim().split(['#', '^']).next()?.trim();
        if target.is_empty() {
            return None;
        }
        let local = Path::new(from).parent()?.join(target);
        self.paths.get(target)
            .or_else(|| self.stems.get(target))
            .or_else(|| self.names.get(target))
            .or_else(|| local.to_str().and_then(|path| self.paths.get(path)))
            .copied()
    }
}
