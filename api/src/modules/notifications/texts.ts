/**
 * Texts of the emails and SMS about auctions, deals, tickets and verification, in the
 * three languages the site ships. Short on purpose: each says what happened and gives
 * one link to the page where the rest is.
 */
import type { Language } from '@shared';
import type { EmailMessage } from '../../services/mailer.ts';

export const NOTIFICATION_KINDS = [
  'outbid',
  'won',
  'sold',
  'unsold',
  'deal_offer',
  'deal_offer_accepted',
  'deal_disputed',
  'deal_completed',
  'deal_cancelled',
  'message',
  'ticket_update',
  'verification_approved',
  'verification_rejected',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface NotificationFacts {
  /** "2019 Toyota Corolla"; empty when the notification is not about a car. */
  car: string;
  /** Whole shekels, when a price is part of the news. */
  price: number | null;
  /** The page to open. */
  link: string;
}

interface Text {
  subject: string;
  body: string;
}
type Localized = Record<Language, (facts: NotificationFacts) => Text>;

const money = (amount: number | null): string => (amount === null ? '' : `₪${amount.toLocaleString('en-US')}`);

const TEXTS: Record<NotificationKind, Localized> = {
  outbid: {
    en: (f) => ({
      subject: `You were outbid on ${f.car}`,
      body: `Someone bid ${money(f.price)} on ${f.car}. You can bid again while the auction is running.`,
    }),
    he: (f) => ({
      subject: `הציעו יותר ממך על ${f.car}`,
      body: `התקבלה הצעה של ${money(f.price)} על ${f.car}. אפשר להציע שוב כל עוד המכרז פעיל.`,
    }),
    ar: (f) => ({
      subject: `هناك مزايدة أعلى من مزايدتك على ${f.car}`,
      body: `قُدّمت مزايدة بقيمة ${money(f.price)} على ${f.car}. يمكنك المزايدة مجدداً ما دام المزاد مستمراً.`,
    }),
  },
  won: {
    en: (f) => ({
      subject: `You won ${f.car}`,
      body: `You won ${f.car} at ${money(f.price)}. Open the deal page to see how to reach the seller and complete the sale.`,
    }),
    he: (f) => ({
      subject: `זכית במכרז על ${f.car}`,
      body: `זכית ב-${f.car} במחיר ${money(f.price)}. בעמוד העסקה מופיעים פרטי המוכר והשלבים להשלמת המכירה.`,
    }),
    ar: (f) => ({
      subject: `فزت بمزاد ${f.car}`,
      body: `فزت بـ ${f.car} بسعر ${money(f.price)}. افتح صفحة الصفقة لمعرفة كيفية التواصل مع البائع وإتمام البيع.`,
    }),
  },
  sold: {
    en: (f) => ({
      subject: `Your ${f.car} was sold`,
      body: `Your ${f.car} sold at ${money(f.price)}. Open the deal page to see how to reach the buyer and complete the sale.`,
    }),
    he: (f) => ({
      subject: `ה-${f.car} שלך נמכר`,
      body: `ה-${f.car} שלך נמכר במחיר ${money(f.price)}. בעמוד העסקה מופיעים פרטי הקונה והשלבים להשלמת המכירה.`,
    }),
    ar: (f) => ({
      subject: `تم بيع سيارتك ${f.car}`,
      body: `بيعت سيارتك ${f.car} بسعر ${money(f.price)}. افتح صفحة الصفقة لمعرفة كيفية التواصل مع المشتري وإتمام البيع.`,
    }),
  },
  unsold: {
    en: (f) => ({
      subject: `The auction for your ${f.car} ended without a sale`,
      body: `The auction for your ${f.car} ended without a sale. You can list the car again.`,
    }),
    he: (f) => ({
      subject: `המכרז על ה-${f.car} שלך הסתיים ללא מכירה`,
      body: `המכרז על ה-${f.car} שלך הסתיים ללא מכירה. אפשר לפרסם את הרכב מחדש.`,
    }),
    ar: (f) => ({
      subject: `انتهى مزاد سيارتك ${f.car} دون بيع`,
      body: `انتهى مزاد سيارتك ${f.car} دون بيع. يمكنك عرض السيارة من جديد.`,
    }),
  },
  deal_offer: {
    en: (f) => ({
      subject: `${f.car} is offered to you`,
      body: `The winner of ${f.car} backed out. You can take the car at your own bid of ${money(f.price)}. The offer is open for a limited time.`,
    }),
    he: (f) => ({
      subject: `ה-${f.car} מוצע לך`,
      body: `הזוכה במכרז על ${f.car} חזר בו. אפשר לקבל את הרכב במחיר ההצעה שלך, ${money(f.price)}. ההצעה פתוחה לזמן מוגבל.`,
    }),
    ar: (f) => ({
      subject: `السيارة ${f.car} معروضة عليك`,
      body: `انسحب الفائز بمزاد ${f.car}. يمكنك أخذ السيارة بسعر مزايدتك ${money(f.price)}. العرض متاح لفترة محدودة.`,
    }),
  },
  deal_offer_accepted: {
    en: (f) => ({
      subject: `A new buyer for your ${f.car}`,
      body: `The next bidder took your ${f.car} at ${money(f.price)}. Open the deal page to complete the sale.`,
    }),
    he: (f) => ({
      subject: `קונה חדש ל-${f.car} שלך`,
      body: `המציע הבא קיבל את ה-${f.car} שלך במחיר ${money(f.price)}. אפשר להשלים את המכירה בעמוד העסקה.`,
    }),
    ar: (f) => ({
      subject: `مشترٍ جديد لسيارتك ${f.car}`,
      body: `قبل المزايد التالي شراء سيارتك ${f.car} بسعر ${money(f.price)}. افتح صفحة الصفقة لإتمام البيع.`,
    }),
  },
  deal_disputed: {
    en: (f) => ({
      subject: `A problem was reported on the sale of ${f.car}`,
      body: `The other side reported a problem with the sale of ${f.car}. An administrator will look at it and decide.`,
    }),
    he: (f) => ({
      subject: `דווחה בעיה במכירת ${f.car}`,
      body: `הצד השני דיווח על בעיה במכירת ${f.car}. מנהל יבדוק את המקרה ויחליט.`,
    }),
    ar: (f) => ({
      subject: `تم الإبلاغ عن مشكلة في بيع ${f.car}`,
      body: `أبلغ الطرف الآخر عن مشكلة في بيع ${f.car}. سيراجع أحد المشرفين الحالة ويتخذ القرار.`,
    }),
  },
  deal_completed: {
    en: (f) => ({
      subject: `The sale of ${f.car} is complete`,
      body: `The sale of ${f.car} was marked complete. Your fees and receipts are on the payments page.`,
    }),
    he: (f) => ({
      subject: `מכירת ${f.car} הושלמה`,
      body: `מכירת ${f.car} סומנה כהושלמה. העמלות והקבלות מופיעות בעמוד התשלומים.`,
    }),
    ar: (f) => ({
      subject: `اكتمل بيع ${f.car}`,
      body: `تم تسجيل بيع ${f.car} كمكتمل. الرسوم والإيصالات موجودة في صفحة المدفوعات.`,
    }),
  },
  deal_cancelled: {
    en: (f) => ({
      subject: `The sale of ${f.car} did not go through`,
      body: `The sale of ${f.car} was closed without the car changing hands. The deal page says how it ended.`,
    }),
    he: (f) => ({
      subject: `מכירת ${f.car} לא יצאה לפועל`,
      body: `מכירת ${f.car} נסגרה בלי שהרכב החליף ידיים. בעמוד העסקה מופיע איך היא הסתיימה.`,
    }),
    ar: (f) => ({
      subject: `لم يكتمل بيع ${f.car}`,
      body: `أُغلقت صفقة ${f.car} دون انتقال السيارة. تجد في صفحة الصفقة كيف انتهت.`,
    }),
  },
  message: {
    en: (f) => ({ subject: `New message about ${f.car}`, body: `You have a new message about the sale of ${f.car}.` }),
    he: (f) => ({ subject: `הודעה חדשה בנוגע ל-${f.car}`, body: `התקבלה הודעה חדשה בנוגע למכירת ${f.car}.` }),
    ar: (f) => ({ subject: `رسالة جديدة بخصوص ${f.car}`, body: `لديك رسالة جديدة بخصوص بيع ${f.car}.` }),
  },
  ticket_update: {
    en: () => ({ subject: 'An update on your support request', body: 'There is an update on your support request.' }),
    he: () => ({ subject: 'עדכון בפנייה שלך לתמיכה', body: 'יש עדכון בפנייה שלך לתמיכה.' }),
    ar: () => ({ subject: 'تحديث على طلب الدعم الخاص بك', body: 'هناك تحديث على طلب الدعم الخاص بك.' }),
  },
  verification_approved: {
    en: () => ({
      subject: 'Your verification was approved',
      body: 'Your documents were checked and your account is verified.',
    }),
    he: () => ({ subject: 'האימות שלך אושר', body: 'המסמכים נבדקו והחשבון שלך מאומת.' }),
    ar: () => ({ subject: 'تمت الموافقة على توثيق حسابك', body: 'تمت مراجعة مستنداتك وأصبح حسابك موثّقاً.' }),
  },
  verification_rejected: {
    en: () => ({
      subject: 'Your verification was not approved',
      body: 'Your documents were checked and could not be approved. The reason is on the verification page, where you can send them again.',
    }),
    he: () => ({
      subject: 'האימות שלך לא אושר',
      body: 'המסמכים נבדקו ולא ניתן היה לאשר אותם. הסיבה מופיעה בעמוד האימות, שם אפשר לשלוח אותם שוב.',
    }),
    ar: () => ({
      subject: 'لم تتم الموافقة على توثيق حسابك',
      body: 'تمت مراجعة مستنداتك ولم يتسنَّ قبولها. السبب مذكور في صفحة التوثيق، ويمكنك إرسالها من جديد من هناك.',
    }),
  },
};

const OPEN: Record<Language, string> = { en: 'Open the page', he: 'לפתיחת העמוד', ar: 'فتح الصفحة' };
const FOOTER: Record<Language, string> = {
  en: 'You can turn these messages off in your account settings.',
  he: 'אפשר לכבות הודעות אלה בהגדרות החשבון.',
  ar: 'يمكنك إيقاف هذه الرسائل من إعدادات الحساب.',
};

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function isNotificationKind(kind: string): kind is NotificationKind {
  return (NOTIFICATION_KINDS as readonly string[]).includes(kind);
}

export function notificationEmail(
  kind: NotificationKind,
  language: Language,
  to: string,
  facts: NotificationFacts
): EmailMessage {
  const { subject, body } = TEXTS[kind][language](facts);
  const direction = language === 'en' ? 'ltr' : 'rtl';
  return {
    to,
    subject,
    text: `${body}\n\n${facts.link}\n\n${FOOTER[language]}`,
    // The car's name comes from the registry and a seller's form, so it is escaped.
    html: `<div dir="${direction}"><p>${escapeHtml(body)}</p><p><a href="${escapeHtml(facts.link)}">${OPEN[language]}</a></p><p style="color:#777;font-size:12px">${FOOTER[language]}</p></div>`,
  };
}

/** One SMS segment where possible: the news and the link. */
export function notificationSms(kind: NotificationKind, language: Language, facts: NotificationFacts): string {
  return `${TEXTS[kind][language](facts).subject}. ${facts.link}`;
}
