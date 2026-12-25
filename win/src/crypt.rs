//! 暗号。画面のコードが使う Web Crypto（crypto.subtle）の中身を、Windows に付いている仕組み（CNG）で動かす。
//! 「暗号は外のライブラリを使わない」という v2 の決まりに合わせるため、計算は自分で書かず、部品も足さない。
//! HKDF だけは CNG に手ごろな口が無いので、決まり（RFC 5869）どおりに HMAC を並べて作る。
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::*;

const TAG: usize = 16;

fn hash(alg: BCRYPT_ALG_HANDLE, key: Option<&[u8]>, data: &[u8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    let (k, n) = key.map_or((null(), 0), |k| (k.as_ptr(), k.len() as u32));
    // SAFETY: 渡す場所と長さは、どれも手元の配列のもの。出力は SHA-256 の長さちょうど
    let r = unsafe { BCryptHash(alg, k, n, data.as_ptr(), data.len() as u32, out.as_mut_ptr(), 32) };
    assert!(r >= 0, "SHA-256 を計算できません（{r:#x}）");
    out
}
pub fn sha256(data: &[u8]) -> [u8; 32] { hash(BCRYPT_SHA256_ALG_HANDLE, None, data) }
fn hmac(key: &[u8], data: &[u8]) -> [u8; 32] { hash(BCRYPT_HMAC_SHA256_ALG_HANDLE, Some(key), data) }

/// 長さは 1〜255×32 バイト
pub fn hkdf(key: &[u8], salt: &[u8], info: &[u8], len: usize) -> Option<Vec<u8>> {
    if len == 0 || len > 255 * 32 { return None; }
    let prk = hmac(if salt.is_empty() { &[0; 32] } else { salt }, key);
    let (mut out, mut last) = (Vec::with_capacity(len + 32), Vec::new());
    for n in 1u8.. {
        let block = hmac(&prk, &[&last[..], info, &[n]].concat());
        out.extend_from_slice(&block);
        if out.len() >= len { break; }
        last = block.to_vec();
    }
    out.truncate(len);
    Some(out)
}

pub fn pbkdf2(pw: &[u8], salt: &[u8], turns: u32, len: usize) -> Option<Vec<u8>> {
    if len == 0 || turns == 0 { return None; }
    let mut out = vec![0u8; len];
    // SAFETY: 渡す場所と長さは、どれも手元の配列のもの
    let r = unsafe { BCryptDeriveKeyPBKDF2(BCRYPT_HMAC_SHA256_ALG_HANDLE, pw.as_ptr(), pw.len() as u32, salt.as_ptr(), salt.len() as u32, turns as u64, out.as_mut_ptr(), len as u32, 0) };
    (r >= 0).then_some(out)
}

struct Key(BCRYPT_KEY_HANDLE);
impl Key {
    fn new(raw: &[u8]) -> Option<Self> {
        if raw.len() != 32 { return None; }
        let mut h = null_mut();
        // SAFETY: 鍵は 32 バイトあると確かめた。鍵の置き場所は Windows に任せる（null）
        let r = unsafe { BCryptGenerateSymmetricKey(BCRYPT_AES_GCM_ALG_HANDLE, &mut h, null_mut(), 0, raw.as_ptr(), 32, 0) };
        (r >= 0).then_some(Self(h))
    }
}
impl Drop for Key {
    // SAFETY: 自分で作った鍵を、1回だけ片付ける
    fn drop(&mut self) { unsafe { BCryptDestroyKey(self.0); } }
}
fn gcm(iv: &[u8], aad: &[u8], tag: &mut [u8; TAG]) -> BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO {
    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO {
        cbSize: size_of::<BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO>() as u32, dwInfoVersion: BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO_VERSION,
        pbNonce: iv.as_ptr().cast_mut(), cbNonce: iv.len() as u32,
        pbAuthData: if aad.is_empty() { null_mut() } else { aad.as_ptr().cast_mut() }, cbAuthData: aad.len() as u32,
        pbTag: tag.as_mut_ptr(), cbTag: TAG as u32, ..Default::default()
    }
}
/// AES-256-GCM。Web Crypto と同じく、暗号文の後ろに確かめの印（16 バイト）を付けて返す
pub fn encrypt(key: &[u8], iv: &[u8], aad: &[u8], data: &[u8]) -> Option<Vec<u8>> {
    if iv.len() != 12 { return None; }
    let k = Key::new(key)?;
    let mut tag = [0u8; TAG];
    let info = gcm(iv, aad, &mut tag);
    let mut out = vec![0u8; data.len() + TAG];
    let mut n = 0;
    // SAFETY: info が指す先（iv・aad・tag）は、呼び終わるまで生きている。出力は入力より長い
    let r = unsafe { BCryptEncrypt(k.0, data.as_ptr(), data.len() as u32, (&raw const info).cast(), null_mut(), 0, out.as_mut_ptr(), data.len() as u32, &mut n, 0) };
    if r < 0 || n as usize != data.len() { return None; }
    out[data.len()..].copy_from_slice(&tag);
    Some(out)
}
/// 鍵・iv・aad・中身のどれかが違えば None
pub fn decrypt(key: &[u8], iv: &[u8], aad: &[u8], data: &[u8]) -> Option<Vec<u8>> {
    if iv.len() != 12 { return None; }
    let (body, tail) = data.split_at_checked(data.len().checked_sub(TAG)?)?;
    let k = Key::new(key)?;
    let mut tag: [u8; TAG] = tail.try_into().ok()?;
    let info = gcm(iv, aad, &mut tag);
    let mut out = vec![0u8; body.len()];
    let mut n = 0;
    // SAFETY: encrypt と同じ
    let r = unsafe { BCryptDecrypt(k.0, body.as_ptr(), body.len() as u32, (&raw const info).cast(), null_mut(), 0, out.as_mut_ptr(), out.len() as u32, &mut n, 0) };
    (r >= 0 && n as usize == body.len()).then_some(out)
}

/// 端末に置く鍵を、Windows の利用者にひもづけて包む（DPAPI）。ファイルだけを持ち出しても、ほかの人やほかの PC では開けない
pub fn wrap(data: &[u8]) -> Option<Vec<u8>> { dpapi(data, true) }
pub fn unwrap(data: &[u8]) -> Option<Vec<u8>> { dpapi(data, false) }
fn dpapi(data: &[u8], seal: bool) -> Option<Vec<u8>> {
    let from = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr().cast_mut() };
    let mut to = CRYPT_INTEGER_BLOB::default();
    // SAFETY: from は読むだけ。to は Windows が用意するので、写してから返す
    unsafe {
        let ok = if seal { CryptProtectData(&from, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut to) } else { CryptUnprotectData(&from, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut to) };
        if ok == 0 || to.pbData.is_null() { return None; }
        let out = std::slice::from_raw_parts(to.pbData, to.cbData as usize).to_vec();
        LocalFree(to.pbData.cast());
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn hex(s: &str) -> Vec<u8> { (0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap()).collect() }

    #[test]
    fn 公開されている試験の値と合う() {
        // FIPS 180-2
        assert_eq!(sha256(b"abc").to_vec(), hex("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
        assert_eq!(sha256(b"").to_vec(), hex("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"));
        // RFC 5869 の1つ目と3つ目（塩も info も無い）
        let okm = hkdf(&[0x0b; 22], &hex("000102030405060708090a0b0c"), &hex("f0f1f2f3f4f5f6f7f8f9"), 42).unwrap();
        assert_eq!(okm, hex("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865"));
        let okm = hkdf(&[0x0b; 22], &[], &[], 42).unwrap();
        assert_eq!(okm, hex("8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8"));
        // RFC 7914 の PBKDF2-HMAC-SHA-256
        assert_eq!(pbkdf2(b"passwd", b"salt", 1, 64).unwrap(), hex("55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783"));
        assert_eq!(pbkdf2(b"Password", b"NaCl", 80000, 64).unwrap(), hex("4ddcd8f60b98be21830cee5ef22701f9641a4418d04c0414aeff08876b34ab56a1d425a1225833549adb841b51c9b3176a272bdebba1d078478f62b397f33c8d"));
        // GCM の仕様書の 256 ビットの例（13・14・16番目）
        let (k0, iv0) = ([0u8; 32], [0u8; 12]);
        assert_eq!(encrypt(&k0, &iv0, &[], &[]).unwrap(), hex("530f8afbc74536b9a963b4f1c4cb738b"));
        assert_eq!(encrypt(&k0, &iv0, &[], &[0; 16]).unwrap(), hex("cea7403d4d606b6e074ec5d3baf39d18d0d1c8a799996bf0265b98b5d48ab919"));
        let k = hex("feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308");
        let iv = hex("cafebabefacedbaddecaf888");
        let p = hex("d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39");
        let a = hex("feedfacedeadbeeffeedfacedeadbeefabaddad2");
        let c = hex("522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f66276fc6ece0f4e1768cddf8853bb2d551b");
        assert_eq!(encrypt(&k, &iv, &a, &p).unwrap(), c);
        assert_eq!(decrypt(&k, &iv, &a, &c).unwrap(), p);
    }
    #[test]
    fn 少しでも違えば開けない() {
        let (k, iv) = ([7u8; 32], [9u8; 12]);
        let c = encrypt(&k, &iv, b"aad", "会社の名前".as_bytes()).unwrap();
        assert_eq!(decrypt(&k, &iv, b"aad", &c).unwrap(), "会社の名前".as_bytes());
        for i in 0..c.len() { let mut x = c.clone(); x[i] ^= 1; assert_eq!(decrypt(&k, &iv, b"aad", &x), None); }
        assert_eq!(decrypt(&k, &iv, b"aaD", &c), None);
        assert_eq!(decrypt(&k, &[8; 12], b"aad", &c), None);
        assert_eq!(decrypt(&[6; 32], &iv, b"aad", &c), None);
        assert_eq!(decrypt(&k, &iv, b"aad", &c[..15]), None);
        assert_eq!(decrypt(&k, &iv, b"aad", &[]), None);
        assert_eq!(encrypt(&k[..16], &iv, &[], b"x"), None);
        // 中身が空のもの（消した印）も行き来できる
        let e = encrypt(&k, &iv, b"aad", &[]).unwrap();
        assert_eq!((e.len(), decrypt(&k, &iv, b"aad", &e)), (16, Some(vec![])));
    }
    #[test]
    fn 端末で包んだ鍵は開けて書き換えると開けない() {
        let w = wrap(b"secret").unwrap();
        assert!(!w.windows(6).any(|x| x == b"secret"));
        assert_eq!(unwrap(&w).unwrap(), b"secret");
        let mut x = w.clone();
        *x.last_mut().unwrap() ^= 1;
        assert_eq!(unwrap(&x), None);
        assert_eq!(unwrap(b"abc"), None);
    }
}
