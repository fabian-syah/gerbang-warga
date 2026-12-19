use gerbang_core::{nik::validate_nik, types::OcrResult};
use regex::Regex;

use crate::paddle::OcrBox;

pub fn fix_ocr_digits(raw: &str) -> String {
    raw.chars()
        .map(|c| match c {
            'O' | 'o' | 'Q' => '0',
            'I' | 'l' | 'L' | '|' | 'h' | 'H' => '1',
            'B' => '8',
            'S' | 's' => '5',
            'Z' | 'z' => '2',
            'G' => '6',
            _ => c,
        })
        .collect()
}

fn normalize_punctuation_spacing(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 4);
    let chars: Vec<char> = s.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        out.push(c);
        if (c == '.' || c == ',') && i + 1 < chars.len() {
            let next = chars[i + 1];
            if next.is_alphanumeric() {
                out.push(' ');
            }
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn normalize_jenis_kelamin(raw: &str) -> Option<String> {
    let up = raw.to_uppercase().replace([' ', '-', ':'], "");
    if up.contains("LAKILAKI") || up.contains("LAKI") || up.contains("AKILAKI") {
        Some("LAKI-LAKI".to_string())
    } else if up.contains("PEREMPUAN") {
        Some("PEREMPUAN".to_string())
    } else {
        None
    }
}

fn normalize_status_perkawinan(raw: &str) -> Option<String> {
    let up = raw.to_uppercase().replace([' ', ':', ';', '.'], "");
    if up.contains("BELUMKAWIN") {
        Some("BELUM KAWIN".to_string())
    } else if up.contains("CERAIHIDUP") {
        Some("CERAI HIDUP".to_string())
    } else if up.contains("CERAIMATI") {
        Some("CERAI MATI".to_string())
    } else if up.contains("KAWIN") {
        Some("KAWIN".to_string())
    } else {
        let trimmed = raw.trim().trim_start_matches([':', '：', ' ']).to_uppercase();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    }
}

fn normalize_agama(raw: &str) -> Option<String> {
    let up = raw.to_uppercase().replace([' ', ':', ';', '.'], "");
    if up.contains("ISLAM") || up.contains("1SLAM") || up.contains("SIAM") || up.contains("SLAM") {
        Some("ISLAM".to_string())
    } else if up.contains("KRISTEN") || up.contains("PROTESTAN") {
        Some("KRISTEN".to_string())
    } else if up.contains("KATOLIK") {
        Some("KATOLIK".to_string())
    } else if up.contains("HINDU") {
        Some("HINDU".to_string())
    } else if up.contains("BUDDHA") || up.contains("BUDHA") {
        Some("BUDDHA".to_string())
    } else if up.contains("KONGHUCU") {
        Some("KONGHUCU".to_string())
    } else {
        None
    }
}

fn clean_value(raw: &str) -> String {
    raw.trim()
        .trim_start_matches([':', '：', ';', ' ', '.'])
        .trim()
        .to_string()
}

fn extract_nik(text: &str, re_nik: &Option<Regex>) -> Option<String> {
    let re = re_nik.as_ref()?;
    let mut fallback: Option<String> = None;
    for m in re.find_iter(text) {
        let candidate = fix_ocr_digits(m.as_str());
        if candidate.bytes().all(|b| b.is_ascii_digit()) {
            if validate_nik(&candidate).is_ok() {
                return Some(candidate);
            }
            if fallback.is_none() {
                fallback = Some(candidate);
            }
        }
    }
    fallback
}

fn split_birth(val: &str, re_date: &Option<Regex>) -> (Option<String>, Option<String>) {
    let cleaned = normalize_punctuation_spacing(&clean_value(val));
    if let Some(re) = re_date {
        if let Some(caps) = re.captures(&cleaned) {
            let date = format!("{}-{}-{}", &caps[1], &caps[2], &caps[3]);
            let place = cleaned[..caps.get(0).unwrap().start()]
                .trim_end_matches(|c: char| c == ',' || c == '.' || c == ' ' || c == ':')
                .trim_start_matches(|c: char| c.is_ascii_lowercase() || c == ':' || c == '：' || c == ' ')
                .trim();
            let place_opt = if place.is_empty() {
                None
            } else {
                Some(place.to_string())
            };
            return (place_opt, Some(date));
        }
    }
    if cleaned.is_empty() {
        (None, None)
    } else {
        (Some(cleaned), None)
    }
}

/// Estimate the card's horizontal tilt slope (dy/dx) from unambiguous KTP anchor pairs.
fn estimate_card_slope(boxes: &[OcrBox], re_nik: &Option<Regex>, re_rtrw: &Option<Regex>) -> f32 {
    let mut slopes = Vec::new();

    let mut push_pair = |lbl: &OcrBox, val: &OcrBox| {
        let dx = val.center_x() - lbl.center_x();
        let dy = val.center_y() - lbl.center_y();
        if dx > 40.0 && dy.abs() < 80.0 {
            slopes.push(dy / dx);
        }
    };

    for lbl in boxes {
        let compact = lbl.text.to_uppercase().replace([' ', '/', '.', ':'], "");
        if compact == "NIK" {
            if let Some(re) = re_nik {
                for val in boxes {
                    if let Some(m) = re.find(&val.text) {
                        if fix_ocr_digits(m.as_str()).bytes().all(|b| b.is_ascii_digit()) {
                            push_pair(lbl, val);
                            break;
                        }
                    }
                }
            }
        } else if compact == "RTRW" || compact == "ATRW" || compact == "RURW" {
            if let Some(re) = re_rtrw {
                for val in boxes {
                    if re.is_match(&val.text) && val.x1 > lbl.x1 {
                        push_pair(lbl, val);
                        break;
                    }
                }
            }
        } else if compact == "AGAMA" {
            for val in boxes {
                if val.x1 > lbl.x1 && normalize_agama(&val.text).is_some() {
                    push_pair(lbl, val);
                    break;
                }
            }
        } else if compact.starts_with("JENIS") && (compact.contains("KELAMIN") || compact.contains("KEIAMIN")) {
            for val in boxes {
                if val.x1 > lbl.x1 && normalize_jenis_kelamin(&val.text).is_some() {
                    push_pair(lbl, val);
                    break;
                }
            }
        }
    }

    if slopes.is_empty() {
        return 0.0;
    }
    slopes.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = slopes.len() / 2;
    let median = if slopes.len() % 2 == 1 {
        slopes[mid]
    } else {
        (slopes[mid - 1] + slopes[mid]) * 0.5
    };
    median.clamp(-0.25, 0.25)
}

/// Find the closest box to the right of `label_box`, compensating for card tilt `slope` (dy/dx),
/// and skipping candidates rejected by `accept`.
fn find_value_right_filtered<F>(
    boxes: &[OcrBox],
    label_idx: usize,
    slope: f32,
    accept: F,
) -> Option<String>
where
    F: Fn(&str) -> bool,
{
    let lbl = &boxes[label_idx];
    let lbl_cx = lbl.center_x();
    let lbl_cy = lbl.center_y();
    let max_dy = (lbl.height() * 1.15).max(18.0);

    let mut best: Option<(f32, f32, &OcrBox)> = None;
    for (i, b) in boxes.iter().enumerate() {
        if i == label_idx {
            continue;
        }
        // Must be to the right of the label (allow slight overlap)
        if b.x1 < lbl.x2 - (lbl.height() * 0.5) {
            continue;
        }
        if !accept(&b.text) {
            continue;
        }
        let expected_y = lbl_cy + slope * (b.center_x() - lbl_cx);
        let dy = (b.center_y() - expected_y).abs();
        if dy > max_dy {
            continue;
        }
        let dx = (b.x1 - lbl.x2).max(0.0);
        let is_better = match best {
            None => true,
            Some((best_dy, best_dx, _)) => {
                dy < best_dy - 2.0 || ((dy - best_dy).abs() <= 2.0 && dx < best_dx)
            }
        };
        if is_better {
            best = Some((dy, dx, b));
        }
    }

    best.map(|(_, _, b)| b.text.clone())
}

fn is_label_like(upper: &str) -> bool {
    let compact = upper.replace([' ', '/', '.', ':'], "");
    compact.starts_with("NIK")
        || compact.starts_with("NAMA")
        || compact.starts_with("NANA")
        || compact.starts_with("TEMPAT")
        || compact.starts_with("JENIS")
        || compact.starts_with("ALAMAT")
        || compact.starts_with("AIAMAT")
        || compact.starts_with("RTRW")
        || compact.starts_with("ATRW")
        || compact.starts_with("KELDESA")
        || compact.starts_with("KEVDESA")
        || compact.starts_with("KECAMATAN")
        || compact.starts_with("AGAMA")
        || compact.starts_with("STATUSPERKAWINAN")
        || compact.starts_with("PEKERJAAN")
        || compact.starts_with("KEWARGANEGARAAN")
        || compact.starts_with("BERLAKU")
        || compact.starts_with("GOLDARAH")
}

pub fn parse_ktp_boxes(boxes: &[OcrBox]) -> OcrResult {
    let mut res = OcrResult::default();
    let re_nik = Regex::new(r"[0-9A-Za-z|]{16}").ok();
    let re_date = Regex::new(r"(\d{2})[-/ .](\d{2})[-/ .](\d{4})").ok();
    let re_rtrw = Regex::new(r"\d{2,3}\s*/\s*\d{2,3}").ok();

    let slope = estimate_card_slope(boxes, &re_nik, &re_rtrw);

    let is_date_like = |s: &str| {
        re_date.as_ref().is_some_and(|re| re.is_match(s))
    };
    let is_rtrw_like = |s: &str| {
        re_rtrw.as_ref().is_some_and(|re| re.is_match(s))
    };
    let is_digits_only = |s: &str| {
        let c = clean_value(s);
        !c.is_empty() && c.chars().all(|ch| ch.is_ascii_digit() || ch == '-' || ch == '/' || ch == ' ')
    };
    let is_valid_nama = |s: &str| {
        let up = s.to_uppercase();
        !up.contains("GOL")
            && !up.contains("DARAH")
            && !clean_value(s).contains(':')
            && !is_date_like(s)
            && !is_rtrw_like(s)
            && !is_label_like(&up)
    };
    let is_valid_birth = |s: &str| {
        let up = s.to_uppercase();
        let c = clean_value(s);
        !up.contains("GOL") && !up.contains("DARAH") && !c.contains(':') && !is_label_like(&up)
    };
    let is_valid_alamat = |s: &str| {
        !is_rtrw_like(s) && !is_date_like(s) && !is_label_like(&s.to_uppercase())
    };
    let is_valid_pekerjaan = |s: &str| {
        !is_date_like(s) && !is_digits_only(s) && !is_label_like(&s.to_uppercase())
    };
    let accept_any = |s: &str| !is_label_like(&s.to_uppercase());

    // 1. NIK pass: scan all boxes first for the best 16-digit candidate
    let mut nik_box: Option<&OcrBox> = None;
    for b in boxes {
        if let Some(nik) = extract_nik(&b.text, &re_nik) {
            if validate_nik(&nik).is_ok() {
                res.nik = Some(nik);
                nik_box = Some(b);
                break;
            }
            if res.nik.is_none() {
                res.nik = Some(nik);
                nik_box = Some(b);
            }
        }
    }

    let mut birth_label_box: Option<&OcrBox> = None;
    // 2. Pair label boxes with inline value or nearest-Y box to the right
    for (i, b) in boxes.iter().enumerate() {
        let raw = b.text.trim();
        let upper = raw.to_uppercase();
        let compact = upper.replace([' ', '/', '.', ':'], "");

        // Helper closure: inline value after keyword/colon, else nearest tilt-compensated right box
        let get_val = |keywords: &[&str], accept: &dyn Fn(&str) -> bool| -> Option<String> {
            if let Some((_, right)) = raw.split_once(':').or_else(|| raw.split_once('：')) {
                let c = clean_value(right);
                if !c.is_empty() && accept(&c) {
                    return Some(c);
                }
            }
            for kw in keywords {
                if let Some(pos) = upper.find(kw) {
                    let tail = clean_value(&raw[pos + kw.len()..]);
                    if !tail.is_empty() && accept(&tail) {
                        return Some(tail);
                    }
                }
            }
            find_value_right_filtered(boxes, i, slope, accept)
        };

        if res.nama.is_none()
            && (compact == "NAMA"
                || compact == "NANA"
                || compact == "NARNA"
                || compact == "WAMA"
                || compact == "HAMA"
                || compact.starts_with("NAMA")
                || compact.starts_with("NANA")
                || compact.starts_with("NARNA"))
            && !compact.starts_with("NAMAT")
        {
            if let Some(v) = get_val(&["NAMA", "NANA", "NARNA", "WAMA", "HAMA"], &is_valid_nama) {
                let cleaned = clean_value(&v);
                if !cleaned.is_empty() {
                    res.nama = Some(cleaned);
                }
            }
        } else if (res.tempat_lahir.is_none() || res.tanggal_lahir.is_none())
            && (compact.starts_with("TEMPAT") || compact.contains("TGLLAHIR") || compact.contains("TGILAHIR"))
        {
            if birth_label_box.is_none() {
                birth_label_box = Some(b);
            }
            if let Some(v) = get_val(&["TEMPAT/TGL LAHIR", "TEMPAT/TGI LAHIR", "LAHIR"], &is_valid_birth) {
                let (place, date) = split_birth(&v, &re_date);
                if res.tempat_lahir.is_none() {
                    res.tempat_lahir = place;
                }
                if res.tanggal_lahir.is_none() {
                    res.tanggal_lahir = date;
                }
            }
        } else if res.jenis_kelamin.is_none()
            && (compact.starts_with("JENIS") || compact.contains("KELAMIN") || compact.contains("KEIAMIN"))
        {
            if let Some(v) = get_val(&["JENIS KELAMIN", "JENIS KEIAMIN", "KELAMIN", "KEIAMIN"], &accept_any) {
                res.jenis_kelamin = normalize_jenis_kelamin(&v);
            }
        } else if res.alamat.is_none()
            && (compact.starts_with("ALAMAT") || compact.starts_with("AIAMAT") || compact.starts_with("ALAMAL"))
        {
            if let Some(v) = get_val(&["ALAMAT", "AIAMAT", "ALAMAL"], &is_valid_alamat) {
                let cleaned = normalize_punctuation_spacing(&clean_value(&v));
                if !cleaned.is_empty() {
                    res.alamat = Some(cleaned);
                }
            }
        } else if res.rt_rw.is_none()
            && (compact.starts_with("RTRW") || compact.starts_with("ATRW") || compact.starts_with("RURW"))
        {
            if let Some(v) = get_val(&["RT/RW", "AT/RW", "RURW"], &is_rtrw_like) {
                if let Some(re) = &re_rtrw {
                    if let Some(m) = re.find(&v) {
                        res.rt_rw = Some(m.as_str().replace(' ', ""));
                    }
                }
            }
        } else if res.kel_desa.is_none()
            && (compact.starts_with("KELDESA") || compact.starts_with("KEVDESA"))
        {
            if let Some(v) = get_val(&["KEL/DESA", "KEV/DESA", "KELDESA", "KEVDESA"], &accept_any) {
                let cleaned = clean_value(&v);
                if !cleaned.is_empty() {
                    res.kel_desa = Some(cleaned);
                }
            }
        } else if res.kecamatan.is_none() && compact.starts_with("KECAMATAN") {
            if let Some(v) = get_val(&["KECAMATAN"], &accept_any) {
                let cleaned = clean_value(&v);
                if !cleaned.is_empty() {
                    if let Some(ag) = normalize_agama(&cleaned) {
                        if res.agama.is_none() {
                            res.agama = Some(ag);
                        }
                    } else {
                        res.kecamatan = Some(cleaned);
                    }
                }
            }
        } else if res.agama.is_none() && compact.starts_with("AGAMA") {
            if let Some(v) = get_val(&["AGAMA"], &accept_any) {
                res.agama = normalize_agama(&v);
            }
        } else if res.status_perkawinan.is_none() && compact.contains("PERKAWINAN") {
            if let Some(v) = get_val(&["STATUS PERKAWINAN", "STATUSPERKAWINAN", "PERKAWINAN"], &accept_any) {
                res.status_perkawinan = normalize_status_perkawinan(&v);
            }
        } else if res.pekerjaan.is_none() && compact.starts_with("PEKERJAAN") {
            if let Some(v) = get_val(&["PEKERJAAN"], &is_valid_pekerjaan) {
                let cleaned = clean_value(&v);
                if !cleaned.is_empty() {
                    res.pekerjaan = Some(cleaned);
                }
            }
        }
    }

    // 3. Fallback positional search for `nama` strictly between NIK and Tempat/Tgl Lahir
    if res.nama.is_none() {
        if let (Some(nb), Some(bb)) = (nik_box, birth_label_box) {
            let min_y = nb.y2 - 4.0;
            let max_y = bb.y1 + bb.height() * 0.6;
            let mut best_nama: Option<(f32, &OcrBox)> = None;
            for b in boxes {
                let cy = b.center_y();
                if cy < min_y || cy > max_y {
                    continue;
                }
                if b.x1 < bb.x2 - bb.height() * 0.5 {
                    continue;
                }
                let raw = clean_value(&b.text);
                if raw.is_empty()
                    || raw.contains(':')
                    || raw.chars().any(|c| c.is_ascii_digit())
                    || !is_valid_nama(&raw)
                {
                    continue;
                }
                let alpha = raw.chars().filter(|c| c.is_ascii_alphabetic()).count();
                let upper = raw.chars().filter(|c| c.is_ascii_uppercase()).count();
                if alpha >= 3 && upper * 2 >= alpha {
                    let is_better = match best_nama {
                        None => true,
                        Some((best_y, _)) => cy < best_y,
                    };
                    if is_better {
                        best_nama = Some((cy, b));
                    }
                }
            }
            if let Some((_, b)) = best_nama {
                res.nama = Some(clean_value(&b.text));
            }
        }
    }

    // Strip trailing digit runs from `tempat_lahir` when `tanggal_lahir` is missing (e.g. "PEKALONGAN10198" -> "PEKALONGAN")
    if res.tanggal_lahir.is_none() {
        if let Some(place) = &mut res.tempat_lahir {
            if let Ok(re_trail) = Regex::new(r"^([A-Za-z .]+?)\s*\d{3,}$") {
                if let Some(caps) = re_trail.captures(place.clone().trim()) {
                    let clean_place = caps[1].trim_end_matches(|c: char| c == ',' || c == '.' || c == ' ');
                    if !clean_place.is_empty() {
                        *place = clean_place.to_string();
                    }
                }
            }
        }
    }

    // 4. Fallback sweep for RT/RW and gender/status/religion if any label was missed
    if res.rt_rw.is_none() {
        if let Some(re) = &re_rtrw {
            for b in boxes {
                if let Some(m) = re.find(&b.text) {
                    res.rt_rw = Some(m.as_str().to_string());
                    break;
                }
            }
        }
    }
    if res.jenis_kelamin.is_none() {
        for b in boxes {
            if let Some(g) = normalize_jenis_kelamin(&b.text) {
                res.jenis_kelamin = Some(g);
                break;
            }
        }
    }
    if res.agama.is_none() {
        for b in boxes {
            if let Some(a) = normalize_agama(&b.text) {
                res.agama = Some(a);
                break;
            }
        }
    }

    // Final safety cleanup on nama prefix noise
    if let Some(n) = &mut res.nama {
        let lower = n.to_lowercase();
        for prefix in ["varnd ", "nard ", "vard ", "wald "] {
            if lower.starts_with(prefix) {
                *n = n[prefix.len()..].trim().to_string();
                break;
            }
        }
        *n = n.trim_matches(|c: char| !c.is_ascii_alphabetic()).to_string();
    }

    match &res.nik {
        None => res.warnings.push("nik_missing".to_string()),
        Some(n) if validate_nik(n).is_err() => res.warnings.push("nik_invalid".to_string()),
        _ => {}
    }
    if res.nama.is_none() {
        res.warnings.push("name_missing".to_string());
    }
    res
}

fn extract_value_after_keywords(line: &str, keywords: &[&str]) -> Option<String> {
    let trimmed = line.trim();
    if let Some((_, val)) = trimmed.split_once(':') {
        let v = val.trim();
        if !v.is_empty() {
            return Some(v.to_string());
        }
    }
    let upper = trimmed.to_uppercase();
    for kw in keywords {
        if let Some(idx) = upper.find(kw) {
            let after = trimmed[idx + kw.len()..].trim_start_matches(|c: char| c == ':' || c == ' ');
            if !after.is_empty() {
                return Some(after.to_string());
            }
        }
    }
    None
}

/// Line-based fallback parser used by `OCR_ENGINE=ocrs`.
pub fn parse_ktp_text(text: &str) -> OcrResult {
    let mut res = OcrResult::default();
    let lines: Vec<&str> = text.lines().map(|l| l.trim()).filter(|l| !l.is_empty()).collect();
    let re_nik = Regex::new(r"[0-9A-Za-z|]{16}").ok();
    let re_date = Regex::new(r"(\d{2})[-/ ](\d{2})[-/ ](\d{4})").ok();
    let re_rtrw = Regex::new(r"\d{3}/\d{3}").ok();

    let mut nik_line_idx: Option<usize> = None;

    for (idx, line) in lines.iter().enumerate() {
        let upper = line.to_uppercase();

        if res.nik.is_none() {
            if let Some(re) = &re_nik {
                for m in re.find_iter(line) {
                    let candidate = fix_ocr_digits(m.as_str());
                    if candidate.bytes().all(|b| b.is_ascii_digit()) {
                        res.nik = Some(candidate);
                        nik_line_idx = Some(idx);
                        break;
                    }
                }
            }
        }

        if res.alamat.is_none() && (upper.starts_with("ALAMAT") || upper.starts_with("NAMAT")) {
            if let Some(v) = extract_value_after_keywords(line, &["ALAMAT", "NAMAT"]) {
                res.alamat = Some(normalize_punctuation_spacing(&v));
            }
        } else if res.nama.is_none() && (upper.starts_with("NAMA") || upper.starts_with("WALD")) {
            if let Some(v) = extract_value_after_keywords(line, &["NAMA", "WALD"]) {
                res.nama = Some(v);
            }
        } else if res.tempat_lahir.is_none()
            && (upper.contains("TEMPAT")
                || upper.contains("TOL LAHIR")
                || upper.contains("TGL LAHIR")
                || upper.contains("EMPAV")
                || upper.contains("EL LAHIR"))
        {
            if let Some(val) = extract_value_after_keywords(
                line,
                &["TEMPAT/TGL LAHIR", "TEMPAT/TOL LAHIR", "EL LAHIR", "LAHIR"],
            ) {
                let (place, date) = split_birth(&val, &re_date);
                res.tempat_lahir = place;
                res.tanggal_lahir = date;
            }
        } else if res.jenis_kelamin.is_none()
            && (upper.contains("JENIS")
                || upper.contains("LONIS")
                || upper.contains("ENIS")
                || upper.contains("KELAMIN")
                || upper.contains("KELAMM")
                || upper.contains("KETAMIN")
                || upper.contains("AKILAKI"))
        {
            res.jenis_kelamin = normalize_jenis_kelamin(line);
        } else if res.rt_rw.is_none() && (upper.contains("RT/RW") || upper.contains("RURW")) {
            if let Some(re) = &re_rtrw {
                if let Some(m) = re.find(line) {
                    res.rt_rw = Some(m.as_str().to_string());
                }
            }
        } else if res.kel_desa.is_none() && (upper.contains("KEL/DESA") || upper.contains("KELDESA")) {
            if let Some(v) = extract_value_after_keywords(line, &["KEL/DESA", "KELDESA"]) {
                let cleaned = if let Some(s) = v.strip_suffix('!') {
                    format!("{}I", s)
                } else {
                    v
                };
                res.kel_desa = Some(cleaned);
            }
        } else if res.kecamatan.is_none() && upper.starts_with("KECAMATAN") {
            if let Some(v) = extract_value_after_keywords(line, &["KECAMATAN"]) {
                let cleaned = if let Some(s) = v.strip_suffix('!') {
                    format!("{}I", s)
                } else {
                    v
                };
                if let Some(ag) = normalize_agama(&cleaned) {
                    if res.agama.is_none() {
                        res.agama = Some(ag);
                    }
                } else {
                    res.kecamatan = Some(cleaned);
                }
            }
        } else if res.agama.is_none() && (upper.starts_with("AGAMA") || upper.starts_with("CAMA")) {
            if let Some(v) = extract_value_after_keywords(line, &["AGAMA", "CAMA"]) {
                res.agama = normalize_agama(&v);
            }
        } else if res.status_perkawinan.is_none() && upper.contains("PERKAWINAN") {
            if let Some(v) = extract_value_after_keywords(line, &["STATUS PERKAWINAN", "PERKAWINAN"]) {
                res.status_perkawinan = normalize_status_perkawinan(&v);
            }
        } else if res.pekerjaan.is_none() && upper.starts_with("PEKERJAAN") {
            if let Some(v) = extract_value_after_keywords(line, &["PEKERJAAN"]) {
                res.pekerjaan = Some(v);
            }
        }
    }

    if res.nama.is_none() {
        if let Some(n_idx) = nik_line_idx {
            if let Some(next_line) = lines.get(n_idx + 1) {
                let upper = next_line.to_uppercase();
                let is_birth_line = upper.contains("TEMPAT")
                    || upper.contains("LAHIR")
                    || upper.contains("EMPAV");
                let alpha_count = next_line.chars().filter(|c| c.is_ascii_alphabetic()).count();
                let upper_count = next_line.chars().filter(|c| c.is_ascii_uppercase()).count();
                if !is_birth_line && alpha_count > 0 && upper_count * 2 >= alpha_count {
                    res.nama = Some(next_line.to_string());
                }
            }
        }
    }

    if let Some(n) = &mut res.nama {
        let lower = n.to_lowercase();
        for prefix in ["varnd ", "nard ", "vard ", "wald "] {
            if lower.starts_with(prefix) {
                *n = n[prefix.len()..].trim().to_string();
                break;
            }
        }
        *n = n.trim_matches(|c: char| !c.is_ascii_alphabetic()).to_string();
    }

    if let (Some(addr), Some(re)) = (&res.alamat, &re_rtrw) {
        let trimmed_addr = addr.trim();
        if re.find(trimmed_addr).is_some_and(|m| m.as_str() == trimmed_addr) {
            if res.rt_rw.is_none() {
                res.rt_rw = Some(trimmed_addr.to_string());
            }
            res.alamat = None;
        }
    }

    match &res.nik {
        None => res.warnings.push("nik_missing".to_string()),
        Some(n) if validate_nik(n).is_err() => res.warnings.push("nik_invalid".to_string()),
        _ => {}
    }
    if res.nama.is_none() {
        res.warnings.push("name_missing".to_string());
    }
    res
}
