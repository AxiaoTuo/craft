const MAX_ASSET_BYTES: usize = 20 * 1024 * 1024; // 20 MiB

// Pure-Rust RFC 4648 Base64 codec (no Cargo.toml additions)
fn decode_base64_value(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let trimmed = input.trim();
    let payload = if let Some(comma_pos) = trimmed.find(";base64,") {
        if trimmed.starts_with("data:") {
            &trimmed[comma_pos + 8..]
        } else {
            trimmed
        }
    } else {
        trimmed
    };

    let clean: Vec<u8> = payload
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();

    if clean.len() % 4 != 0 {
        return Err("Invalid base64 length".to_string());
    }
    if clean.is_empty() {
        return Err("Base64 payload must not be empty".to_string());
    }
    // Pre-check decoded upper bound against 20 MiB
    let estimated_max = (clean.len() / 4) * 3;
    if estimated_max > MAX_ASSET_BYTES + 3 {
        return Err("Asset exceeds 20 MiB limit".to_string());
    }

    let mut out = Vec::with_capacity(estimated_max);
    for (chunk_idx, chunk) in clean.chunks_exact(4).enumerate() {
        let is_last = (chunk_idx + 1) * 4 == clean.len();
        if chunk[0] == b'=' || chunk[1] == b'=' {
            return Err("Invalid base64 padding".to_string());
        }
        if chunk[2] == b'=' && chunk[3] != b'=' {
            return Err("Invalid base64 padding".to_string());
        }
        if (chunk[2] == b'=' || chunk[3] == b'=') && !is_last {
            return Err("Invalid base64 padding".to_string());
        }
        let pad_count = chunk.iter().rev().take_while(|&&b| b == b'=').count();
        if pad_count > 2 || (pad_count > 0 && !is_last) {
            return Err("Invalid base64 padding".to_string());
        }
        let v0 = decode_base64_value(chunk[0]).ok_or("Invalid base64 character")?;
        let v1 = decode_base64_value(chunk[1]).ok_or("Invalid base64 character")?;
        let v2 = if chunk[2] == b'=' {
            0
        } else {
            decode_base64_value(chunk[2]).ok_or("Invalid base64 character")?
        };
        let v3 = if chunk[3] == b'=' {
            0
        } else {
            decode_base64_value(chunk[3]).ok_or("Invalid base64 character")?
        };

        out.push((v0 << 2) | (v1 >> 4));
        if chunk[2] != b'=' {
            out.push((v1 << 4) | (v2 >> 2));
        }
        if chunk[3] != b'=' {
            out.push((v2 << 6) | v3);
        }
    }

    if out.len() > MAX_ASSET_BYTES {
        return Err("Asset exceeds 20 MiB limit".to_string());
    }
    Ok(out)
}

pub fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };

        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}
