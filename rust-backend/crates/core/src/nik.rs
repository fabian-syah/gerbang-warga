use chrono::{Datelike, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use thiserror::Error;

const VALID_PROVINCES: &[&str] = &[
    "11", "12", "13", "14", "15", "16", "17", "18", "19", "21", "31", "32", "33", "34", "35",
    "36", "51", "52", "53", "61", "62", "63", "64", "65", "71", "72", "73", "74", "75", "76",
    "81", "82", "91", "92", "93", "94", "95", "96",
];

#[derive(Debug, Error, PartialEq, Eq)]
pub enum NikError {
    #[error("NIK harus 16 digit angka")]
    InvalidLengthOrChars,
    #[error("kode provinsi tidak valid")]
    InvalidProvince,
    #[error("tanggal lahir pada NIK tidak valid")]
    InvalidBirthDate,
    #[error("tanggal lahir tidak boleh di masa depan")]
    FutureBirthDate,
    #[error("nomor urut NIK tidak valid")]
    InvalidSerial,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NikInfo {
    pub province_code: String,
    pub regency_code: String,
    pub district_code: String,
    pub birth_date: NaiveDate,
    pub gender: String,
}

pub fn validate_nik(nik: &str) -> Result<NikInfo, NikError> {
    if nik.len() != 16 || !nik.bytes().all(|b| b.is_ascii_digit()) {
        return Err(NikError::InvalidLengthOrChars);
    }
    let prov = &nik[0..2];
    if !VALID_PROVINCES.contains(&prov) {
        return Err(NikError::InvalidProvince);
    }
    let dd_raw: u32 = nik[6..8].parse().map_err(|_| NikError::InvalidBirthDate)?;
    let mm: u32 = nik[8..10].parse().map_err(|_| NikError::InvalidBirthDate)?;
    let yy: i32 = nik[10..12].parse().map_err(|_| NikError::InvalidBirthDate)?;

    let (day, gender) = if dd_raw > 40 {
        (dd_raw - 40, "PEREMPUAN".to_string())
    } else {
        (dd_raw, "LAKI-LAKI".to_string())
    };

    let today = Utc::now().date_naive();
    let cur_yy = today.year() % 100;
    let year = if yy > cur_yy { 1900 + yy } else { 2000 + yy };

    let birth_date =
        NaiveDate::from_ymd_opt(year, mm, day).ok_or(NikError::InvalidBirthDate)?;
    if birth_date > today {
        return Err(NikError::FutureBirthDate);
    }
    if &nik[12..16] == "0000" {
        return Err(NikError::InvalidSerial);
    }

    Ok(NikInfo {
        province_code: prov.to_string(),
        regency_code: nik[0..4].to_string(),
        district_code: nik[0..6].to_string(),
        birth_date,
        gender,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_male_nik() {
        let info = validate_nik("3273011505950001").unwrap();
        assert_eq!(info.province_code, "32");
        assert_eq!(info.gender, "LAKI-LAKI");
        assert_eq!(info.birth_date, NaiveDate::from_ymd_opt(1995, 5, 15).unwrap());
    }

    #[test]
    fn valid_female_nik_plus_40() {
        let info = validate_nik("3171025508010002").unwrap();
        assert_eq!(info.gender, "PEREMPUAN");
        assert_eq!(info.birth_date, NaiveDate::from_ymd_opt(2001, 8, 15).unwrap());
    }

    #[test]
    fn invalid_length_and_chars() {
        assert_eq!(validate_nik("327301150595000"), Err(NikError::InvalidLengthOrChars));
        assert_eq!(validate_nik("327301150595000A"), Err(NikError::InvalidLengthOrChars));
    }

    #[test]
    fn invalid_province_and_serial() {
        assert_eq!(validate_nik("9973011505950001"), Err(NikError::InvalidProvince));
        assert_eq!(validate_nik("3273011505950000"), Err(NikError::InvalidSerial));
    }

    #[test]
    fn invalid_date() {
        assert_eq!(validate_nik("3273013102950001"), Err(NikError::InvalidBirthDate));
    }
}
