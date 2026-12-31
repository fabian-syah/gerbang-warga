use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::{Digest, Sha256};
use thiserror::Error;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("kunci harus 32 byte")]
    InvalidKeyLength,
    #[error("gagal enkripsi")]
    EncryptFailed,
    #[error("gagal dekripsi")]
    DecryptFailed,
}

pub fn decode_hex_key(hex_str: &str) -> Result<[u8; 32], CryptoError> {
    let bytes = hex::decode(hex_str.trim()).map_err(|_| CryptoError::InvalidKeyLength)?;
    bytes
        .try_into()
        .map_err(|_| CryptoError::InvalidKeyLength)
}

pub fn hash_nik(nik: &str, pepper: &[u8; 32]) -> Result<Vec<u8>, CryptoError> {
    let mut mac =
        <HmacSha256 as Mac>::new_from_slice(pepper).map_err(|_| CryptoError::InvalidKeyLength)?;
    mac.update(nik.as_bytes());
    Ok(mac.finalize().into_bytes().to_vec())
}

pub fn normalize_identity_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = true;
    for ch in input.trim().chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim_end().to_string()
}

pub fn hash_child_key(nama_anak: &str, usia: i32, nama_ibu: &str) -> String {
    let key = format!(
        "{}|{}|{}",
        normalize_identity_text(nama_anak),
        usia,
        normalize_identity_text(nama_ibu)
    );
    let mut hasher = Sha256::new();
    hasher.update(key.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn encrypt_aes_gcm(plaintext: &[u8], key: &[u8; 32]) -> Result<Vec<u8>, CryptoError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| CryptoError::InvalidKeyLength)?;
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let mut ct = cipher
        .encrypt(nonce, plaintext)
        .map_err(|_| CryptoError::EncryptFailed)?;
    let mut out = Vec::with_capacity(12 + ct.len());
    out.extend_from_slice(&nonce_bytes);
    out.append(&mut ct);
    Ok(out)
}

pub fn decrypt_aes_gcm(data: &[u8], key: &[u8; 32]) -> Result<Vec<u8>, CryptoError> {
    if data.len() < 12 {
        return Err(CryptoError::DecryptFailed);
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| CryptoError::InvalidKeyLength)?;
    let nonce = Nonce::from_slice(&data[..12]);
    cipher
        .decrypt(nonce, &data[12..])
        .map_err(|_| CryptoError::DecryptFailed)
}
