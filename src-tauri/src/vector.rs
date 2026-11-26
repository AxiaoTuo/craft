use std::collections::HashMap;

use serde_json::Value;

/// Dimensionality of XT Craft's local multilingual semantic vectors.
pub const VECTOR_DIM: usize = 256;

/// Model identifier persisted alongside each vector BLOB in SQLite `block_embeddings`.
pub const VECTOR_MODEL: &str = "xt-local-hash-v1";

/// Weight multipliers for title vs body fields and token classes.
const TITLE_FIELD_WEIGHT: f32 = 1.8;
const BODY_FIELD_WEIGHT: f32 = 1.0;

const CJK_UNIGRAM_WEIGHT: f32 = 1.0;
const CJK_BIGRAM_WEIGHT: f32 = 1.65;
const ASCII_WORD_WEIGHT: f32 = 1.5;
const ASCII_TRIGRAM_WEIGHT: f32 = 0.85;

/// Returns `true` for CJK ideographs, Hiragana, Katakana, and Hangul syllables.
#[inline]
fn is_cjk_char(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3400..=0x4DBF   // CJK Unified Ideographs Extension A
        | 0x4E00..=0x9FFF // CJK Unified Ideographs
        | 0xF900..=0xFAFF // CJK Compatibility Ideographs
        | 0x3040..=0x309F // Hiragana
        | 0x30A0..=0x30FF // Katakana
        | 0xAC00..=0xD7AF // Hangul Syllables
        | 0x20000..=0x2A6DF // CJK Extension B
    )
}

/// Deterministic 64-bit FNV-1a hash followed by a SplitMix64 avalanche finalizer.
#[inline]
fn hash_bytes_64(seed: u64, bytes: &[u8]) -> u64 {
    let mut h = seed;
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01B3);
    }
    // SplitMix64 finalizer for strong bit dispersion across bucket & sign bits
    h ^= h >> 30;
    h = h.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    h ^= h >> 27;
    h = h.wrapping_mul(0x94D0_49BB_1331_11EB);
    h ^= h >> 31;
    h
}

#[inline]
fn hash_feature(namespace: u8, token: &str) -> u64 {
    let mut h: u64 = 0xCBF2_9CE4_8422_2325 ^ u64::from(namespace).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    h = hash_bytes_64(h, token.as_bytes());
    h
}

/// Extracts weighted multilingual features from `text` and accumulates signed hashed projections
/// into `buckets` using sublinear TF damping (`1 + ln(tf)`).
fn accumulate_field_features(text: &str, field_weight: f32, buckets: &mut [f32; VECTOR_DIM]) {
    if text.trim().is_empty() || field_weight <= 0.0 {
        return;
    }

    // Track (feature_hash -> (base_weight, raw_tf)) to apply sublinear TF damping cleanly
    let mut feature_counts: HashMap<u64, (f32, u32)> = HashMap::new();

    let mut cjk_run: Vec<char> = Vec::new();
    let mut ascii_word = String::new();

    let flush_cjk = |run: &mut Vec<char>, map: &mut HashMap<u64, (f32, u32)>| {
        if run.is_empty() {
            return;
        }
        let mut buf = [0u8; 8];
        for &ch in run.iter() {
            let s = ch.encode_utf8(&mut buf[..4]);
            let h = hash_feature(b'U', s);
            let entry = map.entry(h).or_insert((CJK_UNIGRAM_WEIGHT, 0));
            entry.1 += 1;
        }
        if run.len() >= 2 {
            let mut pair = String::with_capacity(8);
            for window in run.windows(2) {
                pair.clear();
                pair.push(window[0]);
                pair.push(window[1]);
                let h = hash_feature(b'B', &pair);
                let entry = map.entry(h).or_insert((CJK_BIGRAM_WEIGHT, 0));
                entry.1 += 1;
            }
        }
        run.clear();
    };

    let flush_ascii = |word: &mut String, map: &mut HashMap<u64, (f32, u32)>| {
        if word.is_empty() {
            return;
        }
        if word.len() >= 2 {
            let h = hash_feature(b'W', word);
            let entry = map.entry(h).or_insert((ASCII_WORD_WEIGHT, 0));
            entry.1 += 1;
        }
        if word.len() >= 3 {
            let bytes = word.as_bytes();
            for win in bytes.windows(3) {
                if let Ok(tri) = std::str::from_utf8(win) {
                    let h = hash_feature(b'G', tri);
                    let entry = map.entry(h).or_insert((ASCII_TRIGRAM_WEIGHT, 0));
                    entry.1 += 1;
                }
            }
        }
        word.clear();
    };

    for ch in text.chars() {
        if is_cjk_char(ch) {
            flush_ascii(&mut ascii_word, &mut feature_counts);
            cjk_run.push(ch);
        } else if ch.is_ascii_alphanumeric() {
            flush_cjk(&mut cjk_run, &mut feature_counts);
            ascii_word.push(ch.to_ascii_lowercase());
        } else {
            flush_cjk(&mut cjk_run, &mut feature_counts);
            flush_ascii(&mut ascii_word, &mut feature_counts);
        }
    }
    flush_cjk(&mut cjk_run, &mut feature_counts);
    flush_ascii(&mut ascii_word, &mut feature_counts);

    for (feat_hash, (base_weight, tf)) in feature_counts {
        let bucket = (feat_hash as usize) & (VECTOR_DIM - 1);
        let sign = if ((feat_hash >> 32) & 1) == 0 {
            1.0_f32
        } else {
            -1.0_f32
        };
        let damped_tf = 1.0_f32 + (tf as f32).ln();
        buckets[bucket] += sign * field_weight * base_weight * damped_tf;
    }
}

fn l2_normalize(vec: &mut [f32]) {
    let norm_sq: f64 = vec.iter().map(|&v| f64::from(v) * f64::from(v)).sum();
    if norm_sq <= 1e-18 {
        for v in vec.iter_mut() {
            *v = 0.0;
        }
        return;
    }
    let inv_norm = (1.0 / norm_sq.sqrt()) as f32;
    for v in vec.iter_mut() {
        *v *= inv_norm;
    }
}

/// Computes a deterministic 256-dimensional L2-normalized embedding for a document/block
/// with title boosted 1.8x over body.
pub fn embed_document(title: &str, body: &str) -> Vec<f32> {
    let mut buckets = [0.0_f32; VECTOR_DIM];
    accumulate_field_features(title, TITLE_FIELD_WEIGHT, &mut buckets);
    accumulate_field_features(body, BODY_FIELD_WEIGHT, &mut buckets);
    let mut out = buckets.to_vec();
    l2_normalize(&mut out);
    out
}

/// Computes a deterministic 256-dimensional L2-normalized embedding for a search query.
pub fn embed_query(query: &str) -> Vec<f32> {
    let mut buckets = [0.0_f32; VECTOR_DIM];
    accumulate_field_features(query, 1.0, &mut buckets);
    let mut out = buckets.to_vec();
    l2_normalize(&mut out);
    out
}

/// Serializes an `f32` vector slice into little-endian bytes for SQLite `BLOB` storage.
pub fn encode_f32_le(vec: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(vec.len() * 4);
    for &v in vec {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// Deserializes little-endian bytes from SQLite `BLOB` storage back into an `f32` vector.
pub fn decode_f32_le(bytes: &[u8]) -> Vec<f32> {
    let count = bytes.len() / 4;
    let mut out = Vec::with_capacity(count);
    for chunk in bytes.chunks_exact(4) {
        out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    out
}

/// Computes cosine similarity in `[-1.0, 1.0]` between two vectors.
/// Returns `0.0` if lengths differ, slices are empty, or either vector has zero norm.
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0_f64;
    let mut norm_a = 0.0_f64;
    let mut norm_b = 0.0_f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let xf = f64::from(x);
        let yf = f64::from(y);
        dot += xf * yf;
        norm_a += xf * xf;
        norm_b += yf * yf;
    }
    let denom = (norm_a * norm_b).sqrt();
    if denom <= 1e-12 {
        return 0.0;
    }
    (dot / denom).clamp(-1.0, 1.0) as f32
}

/// Computes a deterministic 128-bit hex content digest for `(title, body)` to skip redundant re-embedding.
pub fn content_hash(title: &str, body: &str) -> String {
    let mut combined = String::with_capacity(title.len() + body.len() + 1);
    combined.push_str(title.trim());
    combined.push('\u{1F}');
    combined.push_str(body.trim());

    let h1 = hash_bytes_64(0xCBF2_9CE4_8422_2325, combined.as_bytes());
    let h2 = hash_bytes_64(0x9E37_79B9_7F4A_7C15, combined.as_bytes());
    format!("{h1:016x}{h2:016x}")
}

/// Extracts indexable `(title, body)` strings from a Craft block's `content` JSON object.
pub fn extract_block_index_text(content: &Value) -> (String, String) {
    let explicit_title = content
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let text = content
        .get("text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let subtitle = content
        .get("subtitle")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let secondary = content
        .get("secondaryText")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let caption = content
        .get("imageCaption")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut body_parts: Vec<&str> = Vec::with_capacity(4);
    if let Some(t) = text {
        if explicit_title != Some(t) {
            body_parts.push(t);
        }
    }
    if let Some(sub) = subtitle {
        if !body_parts.contains(&sub) {
            body_parts.push(sub);
        }
    }
    if let Some(sec) = secondary {
        if !body_parts.contains(&sec) {
            body_parts.push(sec);
        }
    }
    if let Some(cap) = caption {
        if !body_parts.contains(&cap) {
            body_parts.push(cap);
        }
    }

    let title = explicit_title.unwrap_or("").to_string();
    let body = body_parts.join(" ");
    (title, body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn encodes_and_decodes_f32_le_losslessly() {
        let original = embed_document("Craft 架构蓝图", "Local-First SQLite + MCP 双通道设计");
        assert_eq!(original.len(), VECTOR_DIM);

        let bytes = encode_f32_le(&original);
        assert_eq!(bytes.len(), VECTOR_DIM * 4);

        let decoded = decode_f32_le(&bytes);
        assert_eq!(decoded, original);
    }

    #[test]
    fn embeddings_are_deterministic_and_l2_normalized() {
        let v1 = embed_document("macOS 毛玻璃微交互", "Framer Motion spring physics & vibrancy");
        let v2 = embed_document("macOS 毛玻璃微交互", "Framer Motion spring physics & vibrancy");
        assert_eq!(v1, v2);

        let norm: f32 = v1.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!((norm - 1.0).abs() < 1e-5, "Expected unit norm, got {norm}");

        let empty = embed_document("   ", "---");
        assert!(empty.iter().all(|&x| x == 0.0));
        assert_eq!(cosine_similarity(&empty, &v1), 0.0);
    }

    #[test]
    fn cjk_and_english_semantic_recall_ranks_related_notes_higher() {
        let doc_vibrancy = embed_document(
            "macOS 原生毛玻璃与弹簧动效",
            "使用 NSVisualEffectMaterial 实现侧边栏毛玻璃质感与物理弹簧过渡动画",
        );
        let doc_rag = embed_document(
            "Local Vector RAG Retrieval Engine",
            "SQLite hybrid FTS5 trigram search fused with cosine vector embeddings via RRF",
        );
        let doc_cooking = embed_document(
            "周末咖啡冲煮笔记",
            "手冲耶加雪菲水温 92 度，闷蒸三十秒后分段注水风味更干净",
        );

        // CJK semantic query with partial overlap ("毛玻璃动效质感")
        let q_cjk = embed_query("毛玻璃动效质感");
        let sim_vib = cosine_similarity(&q_cjk, &doc_vibrancy);
        let sim_cook = cosine_similarity(&q_cjk, &doc_cooking);
        assert!(
            sim_vib > 0.25 && sim_vib > sim_cook + 0.15,
            "Expected vibrancy doc ({sim_vib}) >> cooking doc ({sim_cook})"
        );

        // English morphological / subword query ("vectorized embedding retrieval")
        let q_en = embed_query("vectorized embedding retrieval");
        let sim_rag = cosine_similarity(&q_en, &doc_rag);
        let sim_vib_en = cosine_similarity(&q_en, &doc_vibrancy);
        assert!(
            sim_rag > 0.25 && sim_rag > sim_vib_en + 0.15,
            "Expected RAG doc ({sim_rag}) >> vibrancy doc ({sim_vib_en})"
        );
    }

    #[test]
    fn title_boost_increases_alignment_with_title_terms() {
        let doc_title_match = embed_document("Fractional Indexing", "General database storage notes");
        let doc_body_match = embed_document("General database storage notes", "Fractional Indexing");
        let q = embed_query("Fractional Indexing");

        let s_title = cosine_similarity(&q, &doc_title_match);
        let s_body = cosine_similarity(&q, &doc_body_match);
        assert!(
            s_title > s_body,
            "Title boost should make title match ({s_title}) score higher than body match ({s_body})"
        );
    }

    #[test]
    fn content_hash_is_stable_and_sensitive_to_changes() {
        let h1 = content_hash("Title A", "Body B");
        let h2 = content_hash("  Title A  ", "Body B");
        let h3 = content_hash("Title A", "Body C");
        let h4 = content_hash("Title ", "ABody B");
        assert_eq!(h1.len(), 32);
        assert_eq!(h1, h2);
        assert_ne!(h1, h3);
        assert_ne!(h1, h4);
    }

    #[test]
    fn extracts_block_index_text_cleanly() {
        let page_content = json!({
            "title": "Craft 架构",
            "text": "Craft 架构",
            "subtitle": "SQLite 本地向量检索",
            "secondaryText": "SQLite 本地向量检索"
        });
        let (title, body) = extract_block_index_text(&page_content);
        assert_eq!(title, "Craft 架构");
        assert_eq!(body, "SQLite 本地向量检索");

        let text_block = json!({ "text": "普通段落正文内容" });
        let (t2, b2) = extract_block_index_text(&text_block);
        assert_eq!(t2, "");
        assert_eq!(b2, "普通段落正文内容");
    }
}
