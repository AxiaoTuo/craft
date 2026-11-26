const DIGITS: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

fn digit_index(ch: u8) -> usize {
    match ch {
        b'0'..=b'9' => (ch - b'0') as usize,
        b'A'..=b'Z' => (ch - b'A') as usize + 10,
        b'a'..=b'z' => (ch - b'a') as usize + 36,
        _ => 0,
    }
}

/// Strip any trailing `'0'` bytes so the fractional-indexing invariant holds:
/// no rank string ends in the minimum digit `'0'`, guaranteeing a valid midpoint
/// exists between any two distinct lexicographical ranks `a < b`.
fn normalize_rank(raw: &str) -> &str {
    let trimmed = raw.trim_end_matches('0');
    if trimmed.is_empty() {
        "1"
    } else {
        trimmed
    }
}

/// Generates clean sequential Fractional Indexing ranks (`"a1"`, `"a2"`, ... `"az"`, `"b1"`...)
/// without trailing `'0'` characters.
pub fn generate_rank_at(index: usize) -> String {
    // 61 non-zero suffix digits: 1..=9, A..=Z, a..=z
    const NON_ZERO: &[u8; 61] = b"123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    let prefix_idx = index / NON_ZERO.len();
    let suffix_idx = index % NON_ZERO.len();

    if prefix_idx < 26 {
        let prefix = (b'a' + prefix_idx as u8) as char;
        let suffix = NON_ZERO[suffix_idx] as char;
        format!("{prefix}{suffix}")
    } else {
        let hi = NON_ZERO[(prefix_idx / NON_ZERO.len()).min(60)] as char;
        let mid = NON_ZERO[prefix_idx % NON_ZERO.len()] as char;
        let lo = NON_ZERO[suffix_idx] as char;
        format!("z{hi}{mid}{lo}")
    }
}

/// Computes an O(1) Fractional Indexing midpoint string strictly between `prev` and `next`
/// (`prev < result < next` under standard ASCII / SQLite BINARY collation).
pub fn generate_rank_between(prev: Option<&str>, next: Option<&str>) -> String {
    let a_opt = prev.filter(|s| !s.is_empty()).map(normalize_rank);
    let b_opt = next.filter(|s| !s.is_empty()).map(normalize_rank);

    match (a_opt, b_opt) {
        (None, None) => "a1".to_string(),
        (None, Some(b)) => midpoint_before(b),
        (Some(a), None) => midpoint_after(a),
        (Some(a), Some(b)) => {
            if a >= b {
                // Defensive fallback if caller passes equal/inverted bounds: append after `a`
                midpoint_after(a)
            } else {
                midpoint_between_slice(a.as_bytes(), Some(b.as_bytes()))
            }
        }
    }
}

fn midpoint_before(b: &str) -> String {
    let bytes = b.as_bytes();
    let mut out = String::new();
    for (i, &ch) in bytes.iter().enumerate() {
        let idx = digit_index(ch);
        if idx > 1 {
            out.push(DIGITS[idx / 2] as char);
            return out;
        }
        out.push('0');
        if idx == 1 {
            // Remaining suffix after `'1'`: recurse between implicit 0 and remaining slice if non-empty
            let rest = &bytes[i + 1..];
            if rest.is_empty() {
                out.push('V');
                return out;
            }
        }
    }
    out.push('V');
    out
}

fn midpoint_after(a: &str) -> String {
    let bytes = a.as_bytes();
    if bytes.len() >= 2 {
        let last = bytes[bytes.len() - 1];
        let last_idx = digit_index(last);
        // Keep sequential appends compact (2 chars) whenever room exists in the last digit
        if last_idx + 1 < DIGITS.len() {
            let mut out = String::from(&a[..bytes.len() - 1]);
            out.push(DIGITS[last_idx + 1] as char);
            return out;
        }
    }
    let first_idx = bytes.first().copied().map(digit_index).unwrap_or(36);
    if bytes.len() == 1 && first_idx + 1 < DIGITS.len() {
        let mut out = String::from(a);
        out.push('V');
        return out;
    }
    format!("{a}V")
}

fn midpoint_between_slice(a: &[u8], b: Option<&[u8]>) -> String {
    let mut out = String::new();
    let mut i = 0usize;
    let mut upper = b;

    loop {
        let idx_a = a.get(i).copied().map(digit_index).unwrap_or(0);
        let idx_b = upper
            .and_then(|ub| ub.get(i).copied().map(digit_index))
            .unwrap_or(DIGITS.len());

        if idx_a == idx_b {
            out.push(DIGITS[idx_a] as char);
            i += 1;
            continue;
        }

        if idx_b - idx_a >= 2 {
            let mid = (idx_a + idx_b) / 2;
            out.push(DIGITS[mid] as char);
            return out;
        }

        // Difference is 1: lock in `idx_a` and lift upper bound for remaining positions
        out.push(DIGITS[idx_a] as char);
        upper = None;
        i += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sequential_ranks_are_strictly_ordered() {
        let mut prev = generate_rank_at(0);
        for idx in 1..250 {
            let curr = generate_rank_at(idx);
            assert!(
                prev < curr,
                "Expected rank[{idx}-1]={prev} < rank[{idx}]={curr}"
            );
            assert!(!curr.ends_with('0'));
            prev = curr;
        }
    }

    #[test]
    fn repeated_midpoint_insertions_preserve_order() {
        let mut items = vec![
            generate_rank_at(0),
            generate_rank_at(1),
            generate_rank_at(2),
        ];

        // Repeatedly insert at front, back, and tightest interior gap
        for step in 0..80 {
            let mode = step % 4;
            match mode {
                0 => {
                    let front = generate_rank_between(None, Some(&items[0]));
                    assert!(front < items[0], "front {front} !< {}", items[0]);
                    items.insert(0, front);
                }
                1 => {
                    let last = items.last().unwrap();
                    let back = generate_rank_between(Some(last), None);
                    assert!(last.as_str() < back.as_str(), "{last} !< back {back}");
                    items.push(back);
                }
                _ => {
                    let pos = step % (items.len() - 1);
                    let mid = generate_rank_between(Some(&items[pos]), Some(&items[pos + 1]));
                    assert!(
                        items[pos] < mid && mid < items[pos + 1],
                        "Failed {} < {} < {}",
                        items[pos],
                        mid,
                        items[pos + 1]
                    );
                    items.insert(pos + 1, mid);
                }
            }
        }
    }
}
