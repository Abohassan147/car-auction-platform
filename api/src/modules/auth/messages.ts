/**
 * Texts of the account emails and SMS, in the three languages the site ships.
 */
import { CODE_EXPIRATION_MINUTES, type Language } from '@shared';
import type { EmailMessage } from '../../services/mailer.ts';

export type CodeEmailKind = 'verify_email' | 'email_change' | 'password_change' | 'password_reset';
export type NoticeKind = 'already_registered' | 'email_changed' | 'password_changed';
export type SmsKind = 'phone_verify' | 'login_otp';

type Localized<T> = Record<Language, T>;

const MINUTES = CODE_EXPIRATION_MINUTES;

const CODE_SUBJECTS: Record<CodeEmailKind, Localized<string>> = {
  verify_email: { en: 'Verify your email', he: 'אימות כתובת האימייל', ar: 'تأكيد البريد الإلكتروني' },
  email_change: { en: 'Confirm your email change', he: 'אישור שינוי האימייל', ar: 'تأكيد تغيير البريد الإلكتروني' },
  password_change: { en: 'Confirm your password change', he: 'אישור שינוי הסיסמה', ar: 'تأكيد تغيير كلمة المرور' },
  password_reset: { en: 'Reset your password', he: 'איפוס סיסמה', ar: 'إعادة تعيين كلمة المرور' },
};

const CODE_LINE: Localized<(code: string) => string> = {
  en: (code) => `Your verification code is ${code}. It expires in ${MINUTES} minutes.`,
  he: (code) => `קוד האימות שלך הוא ${code}. תוקף הקוד ${MINUTES} דקות.`,
  ar: (code) => `رمز التحقق الخاص بك هو ${code}. صالح لمدة ${MINUTES} دقائق.`,
};

const IGNORE_LINE: Localized<string> = {
  en: 'If you did not request this, you can ignore this message.',
  he: 'אם לא ביקשת זאת, אפשר להתעלם מההודעה.',
  ar: 'إذا لم تطلب ذلك، يمكنك تجاهل هذه الرسالة.',
};

const NOTICES: Record<NoticeKind, Localized<{ subject: string; text: string }>> = {
  already_registered: {
    en: {
      subject: 'You already have an account',
      text: 'Someone just tried to create an account with this email address, and one already exists. If that was you, sign in; if you forgot your password, use "Forgot password?" on the sign-in page. If it was not you, no action is needed.',
    },
    he: {
      subject: 'כבר יש לך חשבון',
      text: 'מישהו ניסה כעת לפתוח חשבון עם כתובת האימייל הזו, וכבר קיים חשבון עבורה. אם זה היית את/ה, אפשר פשוט להתחבר; אם שכחת את הסיסמה, לחצ/י על "שכחתי סיסמה" בעמוד ההתחברות. אם לא, אין צורך לעשות דבר.',
    },
    ar: {
      subject: 'لديك حساب بالفعل',
      text: 'حاول أحدهم للتو إنشاء حساب بهذا البريد الإلكتروني، ويوجد حساب مسجّل به مسبقاً. إذا كنت أنت، سجّل الدخول؛ وإذا نسيت كلمة المرور استخدم "نسيت كلمة المرور" في صفحة الدخول. إذا لم تكن أنت، فلا حاجة لأي إجراء.',
    },
  },
  email_changed: {
    en: {
      subject: 'Your account email was changed',
      text: 'The email address of your account was just changed, and this address is no longer linked to it. If you did not do this, contact support immediately.',
    },
    he: {
      subject: 'כתובת האימייל של החשבון שונתה',
      text: 'כתובת האימייל של החשבון שלך שונתה כעת, והכתובת הזו כבר אינה מקושרת אליו. אם לא עשית זאת, יש לפנות לתמיכה מיד.',
    },
    ar: {
      subject: 'تم تغيير بريد حسابك الإلكتروني',
      text: 'تم للتو تغيير البريد الإلكتروني لحسابك، وهذا العنوان لم يعد مرتبطاً به. إذا لم تقم بذلك، تواصل مع الدعم فوراً.',
    },
  },
  password_changed: {
    en: {
      subject: 'Your password was changed',
      text: 'The password of your account was just changed and all other devices were signed out. If you did not do this, reset your password now and contact support.',
    },
    he: {
      subject: 'הסיסמה שלך שונתה',
      text: 'סיסמת החשבון שלך שונתה כעת וכל שאר המכשירים נותקו. אם לא עשית זאת, יש לאפס את הסיסמה עכשיו ולפנות לתמיכה.',
    },
    ar: {
      subject: 'تم تغيير كلمة المرور',
      text: 'تم للتو تغيير كلمة مرور حسابك وتسجيل الخروج من جميع الأجهزة الأخرى. إذا لم تقم بذلك، أعد تعيين كلمة المرور الآن وتواصل مع الدعم.',
    },
  },
};

const SMS: Record<SmsKind, Localized<(code: string) => string>> = {
  phone_verify: {
    en: (code) => `Your phone verification code is ${code}. It expires in ${MINUTES} minutes.`,
    he: (code) => `קוד אימות הטלפון שלך הוא ${code}. תוקף הקוד ${MINUTES} דקות.`,
    ar: (code) => `رمز التحقق من الهاتف هو ${code}. صالح لمدة ${MINUTES} دقائق.`,
  },
  login_otp: {
    en: (code) => `Your login code is ${code}. It expires in ${MINUTES} minutes.`,
    he: (code) => `קוד ההתחברות שלך הוא ${code}. תוקף הקוד ${MINUTES} דקות.`,
    ar: (code) => `رمز تسجيل الدخول هو ${code}. صالح لمدة ${MINUTES} دقائق.`,
  },
};

/** The texts contain no user input, so they go into the HTML as they are. */
function html(language: Language, paragraphs: string[]): string {
  const direction = language === 'en' ? 'ltr' : 'rtl';
  return `<div dir="${direction}">${paragraphs.map((p) => `<p>${p}</p>`).join('')}</div>`;
}

export function codeEmail(kind: CodeEmailKind, language: Language, to: string, code: string): EmailMessage {
  const line = CODE_LINE[language](code);
  const ignore = IGNORE_LINE[language];
  return {
    to,
    subject: CODE_SUBJECTS[kind][language],
    text: `${line} ${ignore}`,
    html: html(language, [line.replace(code, `<strong>${code}</strong>`), ignore]),
  };
}

export function noticeEmail(kind: NoticeKind, language: Language, to: string): EmailMessage {
  const { subject, text } = NOTICES[kind][language];
  return { to, subject, text, html: html(language, [text]) };
}

export function smsText(kind: SmsKind, language: Language, code: string): string {
  return SMS[kind][language](code);
}
