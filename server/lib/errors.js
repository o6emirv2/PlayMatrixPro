'use strict';
/** Uygulama hataları: istemciye her zaman { ok:false, error:KOD, message:'Türkçe açıklama' } döner. */

const MESSAGES = Object.freeze({
  AUTH_REQUIRED: 'Bu işlem için giriş yapmalısın.',
  AUTH_INVALID: 'Oturumun geçersiz veya süresi dolmuş. Lütfen tekrar giriş yap.',
  ACCOUNT_BANNED: 'Hesabın askıya alındı.',
  ACCOUNT_MUTED: 'Sohbet yetkin geçici olarak kısıtlandı.',
  PROFILE_REQUIRED: 'Devam etmek için önce kullanıcı adını belirle.',
  PROFILE_EXISTS: 'Profilin zaten oluşturulmuş.',
  EMAIL_NOT_VERIFIED: 'Bu işlem için e-posta adresini doğrulamalısın.',
  INSUFFICIENT_BALANCE: 'Bakiyen bu işlem için yetersiz.',
  RATE_LIMITED: 'Çok hızlı işlem yapıyorsun. Birkaç saniye bekleyip tekrar dene.',
  VALIDATION: 'Gönderilen bilgiler geçersiz.',
  NOT_FOUND: 'Aradığın kayıt bulunamadı.',
  FORBIDDEN: 'Bu işlem için yetkin yok.',
  CONFLICT: 'İşlem mevcut durumla çakışıyor.',
  MAINTENANCE: 'Bu bölüm şu an bakımda. Lütfen daha sonra tekrar dene.',
  GAME_DISABLED: 'Bu oyun şu an kapalı.',
  SETUP_REQUIRED: 'PlayMatrix kısa bir bakımda. Birkaç dakika içinde yeniden açılacak.',
  SERVICE_UNAVAILABLE: 'Sunucu şu an hizmet veremiyor. Lütfen biraz sonra tekrar dene.',
  USERNAME_TAKEN: 'Bu kullanıcı adı alınmış.',
  USERNAME_INVALID: 'Kullanıcı adı 3–16 karakter olmalı; harf, rakam ve alt çizgi kullanabilirsin.',
  USERNAME_RESERVED: 'Bu kullanıcı adı kullanılamaz.',
  USERNAME_CHANGE_LIMIT: 'Kullanıcı adı değiştirme hakkın doldu.',
  LOGIN_FAILED: 'Kullanıcı adı/e-posta veya şifre hatalı.',
  TOO_MANY_ATTEMPTS: 'Çok fazla hatalı deneme yapıldı. Bir süre sonra tekrar dene.',
  WHEEL_USED: 'Bugünkü çark hakkını kullandın. Yeni hak gece 00:00\'da (TSİ) açılır.',
  WHEEL_DISABLED: 'Günlük çark şu an kapalı.',
  PROMO_NOT_FOUND: 'Bu promosyon kodu bulunamadı.',
  PROMO_INACTIVE: 'Bu promosyon kodu aktif değil.',
  PROMO_EXPIRED: 'Bu promosyon kodunun süresi dolmuş.',
  PROMO_LIMIT: 'Bu promosyon kodunun kullanım limiti dolmuş.',
  PROMO_USED: 'Bu promosyon kodunu daha önce kullandın.',
  PROMO_LEVEL: 'Bu kodu kullanmak için seviyen yetersiz.',
  BET_INVALID: 'Bahis tutarı geçersiz.',
  BET_TOO_LOW: 'Bahis tutarı minimum limitin altında.',
  BET_TOO_HIGH: 'Bahis tutarı maksimum limitin üzerinde.',
  INTERNAL: 'Beklenmeyen bir hata oluştu.'
});

class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message || MESSAGES[code] || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const fail = (status, code, message, extra) => new HttpError(status, code, message, extra);
const messageFor = (code) => MESSAGES[code] || MESSAGES.INTERNAL;

module.exports = { HttpError, fail, messageFor, MESSAGES };
