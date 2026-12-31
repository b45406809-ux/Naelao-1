// D22.M6.3: the recently opened chats, read-only, from this device. Text only: nothing stored is parsed as HTML.
(() => {
  // The words of the offline page, copied from the message catalog (a test keeps them the same).
  const WORDS = {
    en: ["You are offline", "Naelao needs a connection to load this page. Chats you opened recently are below, read-only. Your drafts and unsent messages stay on this device; reconnect and reload to continue."],
    ar: ["أنت غير متصل", "يحتاج Naelao إلى اتصال لتحميل هذه الصفحة. المحادثات التي فتحتها مؤخرًا أدناه للقراءة فقط. تبقى المسودات والرسائل غير المرسلة على هذا الجهاز؛ أعد الاتصال وحدّث الصفحة للمتابعة."],
    es: ["Estás sin conexión", "Naelao necesita conexión para cargar esta página. Abajo están tus chats recientes, solo lectura. Tus borradores y mensajes sin enviar siguen en este dispositivo; reconéctate y recarga."],
    fr: ["Vous êtes hors ligne", "Naelao a besoin d’une connexion pour charger cette page. Vos discussions récentes sont ci-dessous, en lecture seule. Brouillons et messages non envoyés restent sur cet appareil ; reconnectez-vous et rechargez."],
    pt: ["Você está offline", "O Naelao precisa de conexão para carregar esta página. Os chats recentes estão abaixo, somente leitura. Rascunhos e mensagens não enviadas ficam neste aparelho; reconecte e recarregue."],
    ru: ["Нет подключения к сети", "Для загрузки страницы нужно подключение. Ниже — недавние чаты только для чтения. Черновики и неотправленные сообщения остаются на устройстве; подключитесь и обновите страницу."],
    zh: ["您处于离线状态", "Naelao 需要网络才能加载此页面。下方是您最近打开的聊天（只读）。草稿和未发送消息保留在本设备；恢复网络后刷新即可继续。"],
    hi: ["आप ऑफ़लाइन हैं", "इस पेज के लिए Naelao को कनेक्शन चाहिए। हाल की चैट नीचे हैं, केवल पढ़ने के लिए। ड्राफ़्ट और न भेजे संदेश इसी डिवाइस पर रहते हैं; जुड़कर पेज फिर लोड करें।"],
    bn: ["আপনি অফলাইনে", "এই পেজ লোড করতে Naelao-র সংযোগ দরকার। সম্প্রতি খোলা চ্যাট নিচে, শুধু পড়ার জন্য। খসড়া ও না-পাঠানো বার্তা এই ডিভাইসে থাকে; সংযোগ দিয়ে আবার লোড করুন।"],
    ur: ["آپ آف لائن ہیں", "یہ صفحہ لوڈ کرنے کے لیے Naelao کو کنکشن چاہیے۔ حالیہ چیٹس نیچے ہیں، صرف پڑھنے کے لیے۔ ڈرافٹ اور نہ بھیجے پیغامات اسی ڈیوائس پر رہتے ہیں؛ دوبارہ جڑ کر صفحہ لوڈ کریں۔"],
  };
  const chosen = /(?:^|; )naelao_locale=([a-z]+)/.exec(document.cookie || "")?.[1];
  const known = (tag) => Object.prototype.hasOwnProperty.call(WORDS, tag);
  const lang = [chosen, ...((typeof navigator === "undefined" ? [] : navigator.languages) || [])].map((tag) => String(tag || "").split("-")[0]).find(known) || "en";
  const heading = document.getElementById("title");
  if (heading && document.documentElement) {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" || lang === "ur" ? "rtl" : "ltr";
    heading.textContent = WORDS[lang][0];
    document.getElementById("body").textContent = WORDS[lang][1];
    document.title = `Naelao · ${WORDS[lang][0]}`;
  }
  let saved;
  try { saved = JSON.parse(localStorage.getItem("naelao_offline_chats")); } catch { return; }
  const root = document.getElementById("chats");
  const add = (parent, tag, text, className) => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
  };
  for (const chat of Array.isArray(saved?.chats) ? saved.chats : []) {
    add(root, "h2", String(chat?.title ?? "Chat"));
    for (const message of Array.isArray(chat?.messages) ? chat.messages : []) {
      add(root, "p", message?.role === "user" ? "You" : "Bot", "who");
      add(root, "p", String(message?.text ?? ""), "said");
    }
  }
})();
