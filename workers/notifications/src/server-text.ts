// 11.G15: the sentences this worker sends that the server wrote, in the recipient's saved language. Callers keep
// writing English; a sentence that matches none of these goes out as written (a bot's own words, for one).
// Machine translated; no native speaker has reviewed them.

export const SERVER_LOCALES = ["ar", "es", "fr", "pt", "ru", "zh", "hi", "bn", "ur"] as const;

const RULES: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/^(.*) mentioned you$/, ["{1} أشار إليك", "{1} te mencionó", "{1} vous a mentionné", "{1} mencionou você", "{1} упомянул(а) вас", "{1} 提到了您", "{1} ने आपका ज़िक्र किया", "{1} আপনাকে উল্লেখ করেছেন", "{1} نے آپ کا ذکر کیا"]],
  [/^Open the chat to read it\.$/, ["افتح المحادثة لقراءتها.", "Abre el chat para leerlo.", "Ouvrez la discussion pour le lire.", "Abra a conversa para ler.", "Откройте чат, чтобы прочитать.", "打开对话查看。", "पढ़ने के लिए चैट खोलें।", "পড়তে চ্যাট খুলুন।", "پڑھنے کے لیے چیٹ کھولیں۔"]],
  [/^Approval needed: '(.*)' wants to (.*)$/, ["مطلوب موافقتك: «{1}» يريد تنفيذ {2}", "Se necesita aprobación: «{1}» quiere ejecutar {2}", "Approbation requise : « {1} » veut exécuter {2}", "Aprovação necessária: “{1}” quer executar {2}", "Нужно согласие: «{1}» хочет выполнить {2}", "需要审批：“{1}”想执行 {2}", "मंज़ूरी चाहिए: '{1}' {2} करना चाहता है", "অনুমোদন দরকার: '{1}' {2} করতে চায়", "منظوری درکار: '{1}' {2} کرنا چاہتا ہے"]],
  [/^Your bot needs your OK$/, ["بوتك ينتظر موافقتك", "Tu bot necesita tu visto bueno", "Votre bot attend votre accord", "Seu bot precisa do seu OK", "Боту нужно ваше согласие", "您的机器人需要您的批准", "आपके बॉट को आपकी मंज़ूरी चाहिए", "আপনার বটের অনুমোদন দরকার", "آپ کے بوٹ کو آپ کی منظوری چاہیے"]],
  [/^Your bot has a question$/, ["لدى بوتك سؤال", "Tu bot tiene una pregunta", "Votre bot a une question", "Seu bot tem uma pergunta", "У вашего бота есть вопрос", "您的机器人有一个问题", "आपके बॉट का एक सवाल है", "আপনার বটের একটি প্রশ্ন আছে", "آپ کے بوٹ کا ایک سوال ہے"]],
  [/^Naelao notification$/, ["إشعار من Naelao", "Notificación de Naelao", "Notification Naelao", "Notificação do Naelao", "Уведомление Naelao", "Naelao 通知", "Naelao सूचना", "Naelao বিজ্ঞপ্তি", "Naelao اطلاع"]],
  [/^You have an update\.$/, ["لديك تحديث.", "Tienes una novedad.", "Vous avez du nouveau.", "Você tem uma atualização.", "Есть обновление.", "您有一条新动态。", "आपके लिए एक अपडेट है।", "আপনার একটি হালনাগাদ আছে।", "آپ کے لیے ایک اپ ڈیٹ ہے۔"]],
  [/^Stop these emails: (.*)$/, ["لإيقاف هذه الرسائل: {1}", "Dejar de recibir estos correos: {1}", "Ne plus recevoir ces e-mails : {1}", "Parar de receber estes e-mails: {1}", "Отписаться от этих писем: {1}", "停止接收这些邮件：{1}", "ये ईमेल बंद करें: {1}", "এই ইমেইল বন্ধ করুন: {1}", "یہ ای میلز بند کریں: {1}"]],
  [/^Your daily digest(.*)$/, ["ملخصك اليومي{1}", "Tu resumen diario{1}", "Votre résumé quotidien{1}", "Seu resumo diário{1}", "Ваша сводка за день{1}", "您的每日摘要{1}", "आपका दैनिक सारांश{1}", "আপনার দৈনিক সারসংক্ষেপ{1}", "آپ کا روزانہ خلاصہ{1}"]],
  [/^Your daily agent activity digest$/, ["ملخص نشاط الوكلاء اليومي", "Resumen diario de actividad de agentes", "Résumé quotidien de l’activité des agents", "Resumo diário de atividade dos agentes", "Ежедневная сводка активности агентов", "您的每日智能体活动摘要", "एजेंट गतिविधि का दैनिक सारांश", "এজেন্ট কার্যকলাপের দৈনিক সারসংক্ষেপ", "ایجنٹ سرگرمی کا روزانہ خلاصہ"]],
  [/^Payment needs attention$/, ["الدفع يحتاج إلى انتباهك", "El pago requiere atención", "Un paiement demande votre attention", "Pagamento requer atenção", "Проблема с оплатой", "付款需要处理", "भुगतान पर ध्यान दें", "পেমেন্টে মনোযোগ দরকার", "ادائیگی پر توجہ درکار"]],
  [/^A payment for your product subscription failed\. Sign in to review your current plan status and payment options\.$/, ["فشل دفع اشتراكك. سجّل الدخول لمراجعة حالة خطتك وخيارات الدفع.", "Falló un pago de tu suscripción. Inicia sesión para revisar tu plan y las opciones de pago.", "Un paiement de votre abonnement a échoué. Connectez-vous pour vérifier votre offre et vos moyens de paiement.", "Um pagamento da sua assinatura falhou. Entre para ver seu plano e as opções de pagamento.", "Платёж по подписке не прошёл. Войдите, чтобы проверить тариф и способы оплаты.", "您的订阅付款失败。请登录查看套餐状态和付款方式。", "आपकी सदस्यता का भुगतान विफल हुआ। प्लान और भुगतान विकल्प देखने के लिए साइन इन करें।", "আপনার সাবস্ক্রিপশনের পেমেন্ট ব্যর্থ হয়েছে। প্ল্যান ও পেমেন্ট দেখতে সাইন ইন করুন।", "آپ کی سبسکرپشن کی ادائیگی ناکام ہوئی۔ پلان اور ادائیگی دیکھنے کے لیے سائن اِن کریں۔"]],
  [/^Action needed: payment for your Naelao plan failed$/, ["إجراء مطلوب: فشل دفع خطة Naelao", "Acción necesaria: falló el pago de tu plan Naelao", "Action requise : le paiement de votre offre Naelao a échoué", "Ação necessária: o pagamento do plano Naelao falhou", "Требуется действие: оплата тарифа Naelao не прошла", "需要处理：您的 Naelao 套餐付款失败", "कार्रवाई ज़रूरी: Naelao प्लान का भुगतान विफल", "পদক্ষেপ দরকার: Naelao প্ল্যানের পেমেন্ট ব্যর্থ", "کارروائی درکار: Naelao پلان کی ادائیگی ناکام"]],
  [/^Action needed: payment for your subscription failed$/, ["إجراء مطلوب: فشل دفع اشتراكك", "Acción necesaria: falló el pago de tu suscripción", "Action requise : le paiement de votre abonnement a échoué", "Ação necessária: o pagamento da assinatura falhou", "Требуется действие: оплата подписки не прошла", "需要处理：您的订阅付款失败", "कार्रवाई ज़रूरी: सदस्यता का भुगतान विफल", "পদক্ষেপ দরকার: সাবস্ক্রিপশনের পেমেন্ট ব্যর্থ", "کارروائی درکار: سبسکرپشن کی ادائیگی ناکام"]],
  [/^Reset your Naelao password$/, ["إعادة تعيين كلمة مرور Naelao", "Restablece tu contraseña de Naelao", "Réinitialisez votre mot de passe Naelao", "Redefina sua senha do Naelao", "Сброс пароля Naelao", "重置您的 Naelao 密码", "अपना Naelao पासवर्ड रीसेट करें", "আপনার Naelao পাসওয়ার্ড রিসেট করুন", "اپنا Naelao پاس ورڈ ری سیٹ کریں"]],
  [/^Invitation to join (.*)$/, ["دعوة للانضمام إلى {1}", "Invitación para unirte a {1}", "Invitation à rejoindre {1}", "Convite para participar de {1}", "Приглашение в {1}", "邀请您加入 {1}", "{1} से जुड़ने का निमंत्रण", "{1}-এ যোগ দেওয়ার আমন্ত্রণ", "{1} میں شامل ہونے کی دعوت"]],
  [/^Managed service cost warning$/, ["تحذير بشأن تكلفة الخدمة المُدارة", "Aviso de coste de servicio gestionado", "Alerte de coût d’un service géré", "Alerta de custo de serviço gerenciado", "Предупреждение о расходах на сервис", "托管服务费用提醒", "प्रबंधित सेवा लागत चेतावनी", "পরিচালিত সেবার খরচ সতর্কতা", "منظم سروس لاگت کی تنبیہ"]],
  [/^Assistant update$/, ["تحديث من المساعد", "Novedad del asistente", "Nouvelles de l’assistant", "Atualização do assistente", "Новости от помощника", "助手动态", "सहायक का अपडेट", "সহকারীর হালনাগাদ", "اسسٹنٹ اپ ڈیٹ"]],
  [/^A WhatsApp message was not sent$/, ["لم تُرسل رسالة WhatsApp", "No se envió un mensaje de WhatsApp", "Un message WhatsApp n’a pas été envoyé", "Uma mensagem do WhatsApp não foi enviada", "Сообщение WhatsApp не отправлено", "一条 WhatsApp 消息未发送", "एक WhatsApp संदेश नहीं भेजा गया", "একটি WhatsApp বার্তা পাঠানো হয়নি", "ایک WhatsApp پیغام نہیں بھیجا گیا"]],
  [/^The person with the number ending (\d+) last wrote more than 24 hours ago, so WhatsApp allows only an approved template until they write again\.$/, ["آخر رسالة من صاحب الرقم المنتهي بـ {1} كانت قبل أكثر من 24 ساعة، لذا لا يسمح WhatsApp إلا بقالب معتمد حتى يكتب مجددًا.", "La persona con el número terminado en {1} escribió hace más de 24 horas; WhatsApp solo permite una plantilla aprobada hasta que vuelva a escribir.", "La personne au numéro finissant par {1} a écrit il y a plus de 24 heures : WhatsApp n’autorise qu’un modèle approuvé jusqu’à son prochain message.", "A pessoa com número final {1} escreveu há mais de 24 horas; o WhatsApp só permite um modelo aprovado até que ela escreva de novo.", "Собеседник с номером на {1} писал более 24 часов назад, поэтому WhatsApp разрешает только одобренный шаблон, пока он не напишет снова.", "尾号 {1} 的联系人上次来信已超过 24 小时，在对方再次来信前 WhatsApp 只允许发送已批准的模板。", "{1} पर खत्म होने वाले नंबर ने 24 घंटे से पहले लिखा था, इसलिए दोबारा लिखने तक WhatsApp केवल स्वीकृत टेम्पलेट भेजने देता है।", "{1} দিয়ে শেষ নম্বরটি ২৪ ঘণ্টারও আগে লিখেছিল, তাই আবার না লেখা পর্যন্ত WhatsApp কেবল অনুমোদিত টেমপ্লেট দেয়।", "{1} پر ختم نمبر نے 24 گھنٹے سے پہلے لکھا تھا، اس لیے دوبارہ لکھنے تک WhatsApp صرف منظور شدہ ٹیمپلیٹ کی اجازت دیتا ہے۔"]],
  [/^A webhook was switched off$/, ["تم إيقاف خطاف ويب", "Se desactivó un webhook", "Un webhook a été désactivé", "Um webhook foi desativado", "Вебхук отключён", "一个 Webhook 已停用", "एक webhook बंद कर दिया गया", "একটি webhook বন্ধ করা হয়েছে", "ایک webhook بند کر دیا گیا"]],
  [/^Deliveries to (.*) failed for three days, so it was switched off\.$/, ["فشل التسليم إلى {1} لثلاثة أيام، فتم إيقافه.", "Las entregas a {1} fallaron durante tres días, así que se desactivó.", "Les envois vers {1} ont échoué pendant trois jours ; il a été désactivé.", "As entregas para {1} falharam por três dias, então ele foi desativado.", "Доставка на {1} не удавалась три дня, поэтому вебхук отключён.", "向 {1} 的投递连续三天失败，已将其停用。", "{1} पर तीन दिन तक डिलीवरी विफल रही, इसलिए इसे बंद कर दिया गया।", "{1}-এ তিন দিন ডেলিভারি ব্যর্থ হওয়ায় এটি বন্ধ করা হয়েছে।", "{1} پر تین دن ترسیل ناکام رہی، اس لیے بند کر دیا گیا۔"]],
];

export function localizeServerText(text: string, language: string | null | undefined): string {
  const column = (SERVER_LOCALES as readonly string[]).indexOf(language?.split("-")[0]?.toLowerCase() ?? "");
  if (column < 0) return text;
  for (const [pattern, translations] of RULES) {
    const match = pattern.exec(text);
    if (match) return translations[column]!.replace(/\{(\d)\}/g, (_, at: string) => match[Number(at)] ?? "");
  }
  return text;
}

const BY_ID = ["SELECT preferred_language FROM users WHERE id = ?", "SELECT preferred_language FROM product_end_users WHERE end_user_id = ? AND preferred_language IS NOT NULL LIMIT 1"];
const BY_EMAIL = ["SELECT preferred_language FROM users WHERE email = ? AND preferred_language IS NOT NULL LIMIT 1", "SELECT preferred_language FROM product_end_users WHERE email = ? AND preferred_language IS NOT NULL LIMIT 1"];

/** The saved language of who gets this. Null when none is saved or it cannot be read: English then. */
export async function recipientLanguage(db: D1Database, who: { userId?: string | undefined; email?: string | undefined }): Promise<string | null> {
  const [queries, value] = who.userId ? [BY_ID, who.userId] : [BY_EMAIL, who.email?.trim().toLowerCase()];
  if (!value) return null;
  try {
    for (const sql of queries) {
      const row = await db.prepare(sql).bind(value).first<{ preferred_language: string | null }>();
      if (row?.preferred_language) return row.preferred_language;
    }
  } catch {
    /* no saved language is the safe answer */
  }
  return null;
}
