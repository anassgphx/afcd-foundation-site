// Mailing list: the words subscribers see (confirmation email, unsubscribe footer, the confirm/unsubscribe pages) in
// English, French and Arabic. Staff-facing text stays English like the rest of Studio.
export const LANGS = ['en', 'fr', 'ar'] as const;
export type Lang = (typeof LANGS)[number];
export const isLang = (x: unknown): x is Lang => typeof x === 'string' && (LANGS as readonly string[]).includes(x);
export const LANG_LABEL: Record<Lang, string> = { en: 'English', fr: 'French', ar: 'Arabic' };

/** What a person agrees to when they confirm (kept in their consent record). */
export const CONSENT_TEXT = 'Receive AFCD’s newsletter by email (calls for applications, programme news and stories, a few times a year). Unsubscribe at any time.';

type Words = {
  confirm: { subject: string; preheader: string; heading: string; body: string; button: string; fallback: string };
  footer: { text: string; label: string };
  page: {
    back: string;
    confirmTitle: string; confirmText: string; confirmButton: string;
    confirmedTitle: string; confirmedText: string;
    unsubTitle: string; unsubText: string; unsubButton: string;
    unsubDoneTitle: string; unsubDoneText: string;
    badTitle: string; badText: string;
  };
};

export const WORDS: Record<Lang, Words> = {
  en: {
    confirm: {
      subject: 'Confirm your subscription to AFCD’s newsletter',
      preheader: 'One click and you’re on the list.',
      heading: 'One more step',
      body: 'Please confirm that you want to receive AFCD’s newsletter: calls for applications, programme news and stories, a few times a year.\n\nIf you didn’t ask for this, just ignore this email and you won’t hear from us.',
      button: 'Confirm my subscription',
      fallback: 'If the button doesn’t work, open this link:',
    },
    footer: { text: 'You’re receiving this because you subscribed to AFCD’s newsletter.', label: 'Unsubscribe' },
    page: {
      back: 'Back to the website',
      confirmTitle: 'Confirm your subscription', confirmText: 'Click the button to start receiving AFCD’s newsletter.', confirmButton: 'Confirm',
      confirmedTitle: 'You’re subscribed. Thank you!', confirmedText: 'Our next newsletter will arrive in your inbox. You can unsubscribe at any time from the link at the bottom of every email.',
      unsubTitle: 'Unsubscribe from AFCD’s newsletter?', unsubText: 'You won’t receive our newsletter any more. You can subscribe again at any time.', unsubButton: 'Unsubscribe',
      unsubDoneTitle: 'You’re unsubscribed', unsubDoneText: 'You won’t receive any more newsletters from us. Thank you for having been with us.',
      badTitle: 'This link has expired', badText: 'It may have been used already. To subscribe, use the form at the bottom of any page on our website.',
    },
  },
  fr: {
    confirm: {
      subject: 'Confirmez votre abonnement à la newsletter de l’AFCD',
      preheader: 'Un clic et vous êtes inscrit·e.',
      heading: 'Encore une étape',
      body: 'Merci de confirmer que vous souhaitez recevoir la newsletter de l’AFCD : appels à candidatures, actualités des programmes et histoires, quelques fois par an.\n\nSi vous n’êtes pas à l’origine de cette demande, ignorez simplement cet e-mail : vous ne recevrez rien de notre part.',
      button: 'Confirmer mon abonnement',
      fallback: 'Si le bouton ne fonctionne pas, ouvrez ce lien :',
    },
    footer: { text: 'Vous recevez cet e-mail car vous êtes abonné·e à la newsletter de l’AFCD.', label: 'Se désabonner' },
    page: {
      back: 'Retour au site',
      confirmTitle: 'Confirmez votre abonnement', confirmText: 'Cliquez sur le bouton pour recevoir la newsletter de l’AFCD.', confirmButton: 'Confirmer',
      confirmedTitle: 'Vous êtes abonné·e. Merci !', confirmedText: 'Notre prochaine newsletter arrivera dans votre boîte de réception. Vous pouvez vous désabonner à tout moment grâce au lien en bas de chaque e-mail.',
      unsubTitle: 'Se désabonner de la newsletter de l’AFCD ?', unsubText: 'Vous ne recevrez plus notre newsletter. Vous pourrez vous réabonner à tout moment.', unsubButton: 'Se désabonner',
      unsubDoneTitle: 'Vous êtes désabonné·e', unsubDoneText: 'Vous ne recevrez plus de newsletter de notre part. Merci d’avoir été parmi nous.',
      badTitle: 'Ce lien a expiré', badText: 'Il a peut-être déjà été utilisé. Pour vous abonner, utilisez le formulaire en bas de n’importe quelle page de notre site.',
    },
  },
  ar: {
    confirm: {
      subject: 'أكّد اشتراكك في النشرة الإخبارية لـ AFCD',
      preheader: 'نقرة واحدة وتصبح ضمن القائمة.',
      heading: 'خطوة أخيرة',
      body: 'يُرجى تأكيد رغبتك في تلقي النشرة الإخبارية لـ AFCD: دعوات الترشح وأخبار البرامج والقصص، بضع مرات في السنة.\n\nإذا لم تطلب ذلك، تجاهل هذه الرسالة ولن تصلك منا أي رسائل.',
      button: 'تأكيد اشتراكي',
      fallback: 'إذا لم يعمل الزر، افتح هذا الرابط:',
    },
    footer: { text: 'تصلك هذه الرسالة لأنك مشترك في النشرة الإخبارية لـ AFCD.', label: 'إلغاء الاشتراك' },
    page: {
      back: 'العودة إلى الموقع',
      confirmTitle: 'أكّد اشتراكك', confirmText: 'انقر على الزر لتبدأ في تلقي النشرة الإخبارية لـ AFCD.', confirmButton: 'تأكيد',
      confirmedTitle: 'تم اشتراكك. شكرًا لك!', confirmedText: 'ستصل نشرتنا القادمة إلى بريدك. يمكنك إلغاء الاشتراك في أي وقت من الرابط أسفل كل رسالة.',
      unsubTitle: 'إلغاء الاشتراك في النشرة الإخبارية لـ AFCD؟', unsubText: 'لن تصلك نشرتنا بعد الآن. يمكنك الاشتراك من جديد في أي وقت.', unsubButton: 'إلغاء الاشتراك',
      unsubDoneTitle: 'تم إلغاء اشتراكك', unsubDoneText: 'لن تصلك أي نشرات أخرى منا. شكرًا لأنك كنت معنا.',
      badTitle: 'انتهت صلاحية هذا الرابط', badText: 'ربما استُخدم من قبل. للاشتراك، استعمل النموذج أسفل أي صفحة في موقعنا.',
    },
  },
};
