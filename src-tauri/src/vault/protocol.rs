use std::path::Path;

pub fn mime(path:&str)->Option<&'static str> {
    match Path::new(path).extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png"=>Some("image/png"),"jpg"|"jpeg"=>Some("image/jpeg"),"webp"=>Some("image/webp"),
        "gif"=>Some("image/gif"),"avif"=>Some("image/avif"),"bmp"=>Some("image/bmp"),
        "tiff"|"tif"=>Some("image/tiff"),"pdf"=>Some("application/pdf"),_=>None
    }
}

pub fn encode(input:&str)->String {
    let mut encoded=String::new();
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { encoded.push(char::from(b)); }
        else { use std::fmt::Write; let _=write!(encoded,"%{b:02X}"); }
    }
    encoded
}

pub fn decode(input:&str)->Option<String> {
    let mut remaining=input.as_bytes();
    let mut decoded=Vec::new();
    while let Some((&first,rest))=remaining.split_first() {
        if first==b'%' {
            let hex=std::str::from_utf8(rest.get(..2)?).ok()?;
            decoded.push(u8::from_str_radix(hex,16).ok()?);
            remaining=&rest[2..];
        } else {decoded.push(first); remaining=rest;}
    }
    String::from_utf8(decoded).ok()
}

pub fn read(root:&Path,path:&str)->Option<(&'static str,Vec<u8>)> {
    let abs=super::index::confined(root,path).ok()?;
    let content_type=mime(abs.to_str()?)?;
    if !abs.is_file() || abs.metadata().ok()?.len()>64*1024*1024 {return None;}
    Some((content_type,std::fs::read(abs).ok()?))
}
