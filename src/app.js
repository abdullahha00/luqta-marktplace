import { categories, cities, formatPrice, sampleListings } from "./data.js";
import { emptyState, escapeHTML, productCard, sectionHeading } from "./components.js";

const isStaticPreview = document.documentElement.dataset.staticPreview === "true";

const storage = {
  read(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value ? JSON.parse(value) : fallback;
    } catch (error) {
      console.error(`تعذر قراءة ${key} من التخزين المحلي`, error);
      return fallback;
    }
  },
  write(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      console.error(`تعذر حفظ ${key} في التخزين المحلي`, error);
      showToast("تعذر حفظ التغيير على هذا الجهاز");
      return false;
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
      return true;
    } catch (error) {
      console.error(`تعذر حذف ${key} من التخزين المحلي`, error);
      return false;
    }
  },
};

storage.remove("luqta-auth");

const state = {
  page: "home",
  category: "everything",
  search: "",
  filters: { city: "كل المدن", condition: "الكل", sort: "newest", min: "", max: "" },
  listings: [...sampleListings, ...storage.read("luqta-listings", [])],
  favorites: storage.read("luqta-favorites", []),
  accountTab: "my-listings",
  authMode: "login",
  user: null,
  conversations: [],
  messages: [],
  activeConversationId: null,
  unreadCount: 0,
};

let selectedAdImages = [];

const app = document.querySelector("#app");
const modalRoot = document.querySelector("#modal-root");
const toastRoot = document.querySelector("#toast-root");

function showToast(message) {
  toastRoot.innerHTML = `<div class="toast">${escapeHTML(message)}</div>`;
  window.setTimeout(() => {
    toastRoot.innerHTML = "";
  }, 2600);
}

function showPreviewNotice() {
  showToast("هذه معاينة للشكل فقط؛ الوظائف تحتاج الخادم.");
}

function clearSession(message) {
  state.user = null;
  state.conversations = [];
  state.messages = [];
  state.activeConversationId = null;
  state.unreadCount = 0;
  storage.remove("luqta-auth");
  state.listings = state.listings.map((listing) => ({ ...listing, owner: false }));
  render();
  if (message) showToast(message);
}

function normalizePhone(rawPhone) {
  const digits = rawPhone.replace(/\D/g, "");
  if (digits.startsWith("00")) return digits.slice(2);
  if (digits.startsWith("0")) return `963${digits.slice(1)}`;
  if (digits.startsWith("963")) return digits;
  return `963${digits}`;
}

async function loadAuthenticatedAccount() {
  if (isStaticPreview) return false;
  try {
    const profileResponse = await fetch("/api/auth/me");
    if (profileResponse.status === 401 || profileResponse.status === 404) {
      clearSession(state.user ? "انتهت صلاحية الجلسة؛ سجّل الدخول من جديد" : null);
      return false;
    }
    if (!profileResponse.ok) {
      throw new Error(`GET /api/auth/me returned ${profileResponse.status}`);
    }

    const user = await profileResponse.json();
    const listingsResponse = await fetch("/api/account/listings");
    if (listingsResponse.status === 401) {
      clearSession("انتهت صلاحية الجلسة؛ سجّل الدخول من جديد");
      return false;
    }
    if (!listingsResponse.ok) {
      throw new Error(
        `GET /api/account/listings returned ${listingsResponse.status}`,
      );
    }

    const myListings = await listingsResponse.json();
    const mineById = new Map(
      myListings.map((listing) => [
        String(listing.id),
        {
          ...listing,
          id: String(listing.id),
          sellerAccountId: listing.seller_account_id,
          owner: true,
        },
      ]),
    );
    state.user = user;
    state.listings = state.listings.map((listing) =>
      mineById.get(String(listing.id)) ?? {
        ...listing,
        owner: listing.owner && String(listing.id).startsWith("local-"),
      },
    );
    const existingIds = new Set(state.listings.map((listing) => String(listing.id)));
    state.listings.push(
      ...myListings
        .filter((listing) => !existingIds.has(String(listing.id)))
        .map((listing) => ({
          ...listing,
          id: String(listing.id),
          sellerAccountId: listing.seller_account_id,
          owner: true,
        })),
    );
    render();
    await loadInbox({ renderPage: false });
    return true;
  } catch (error) {
    console.error("تعذر تحميل بيانات الحساب", error);
    render();
    showToast("تعذر تحميل بيانات الحساب من الخادم");
    return false;
  }
}

function visibleListings() {
  const query = state.search.trim().toLocaleLowerCase("ar");
  return state.listings.filter((listing) => {
    const matchesCategory =
      state.category === "everything" || listing.category === state.category;
    const text = `${listing.title} ${listing.city} ${listing.description}`.toLocaleLowerCase("ar");
    const matchesQuery = !query || text.includes(query);
    const matchesCity =
      state.filters.city === "كل المدن" || listing.city === state.filters.city;
    const matchesCondition =
      state.filters.condition === "الكل" || listing.condition === state.filters.condition;
    const matchesMin = !state.filters.min || listing.price >= Number(state.filters.min);
    const matchesMax = !state.filters.max || listing.price <= Number(state.filters.max);
    return matchesCategory && matchesQuery && matchesCity && matchesCondition && matchesMin && matchesMax;
  }).sort((first, second) => {
    if (state.filters.sort === "price-low") return first.price - second.price;
    if (state.filters.sort === "price-high") return second.price - first.price;
    return state.listings.indexOf(second) - state.listings.indexOf(first);
  });
}

function renderHome() {
  const categoriesHTML = categories.map((category) => `
    <button class="category-tile" data-category="${category.id}">
      <span class="category-icon">${category.icon}</span>
      <strong>${category.label}</strong>
      <small>${category.count} إعلان</small>
    </button>`).join("");
  const featured = state.listings.filter((listing) => listing.featured).slice(0, 4);
  return `
    <section class="hero">
      <div class="hero-content">
        <span class="eyebrow"><span class="eyebrow-dot"></span> سوق الناس للناس</span>
        <h1>الشيء اللي تدور عليه…<br /><span>يمكن يكون لقطة.</span></h1>
        <p>بيع، اشترِ، أو أجّر — كل شيء قريب منك وبخطوات بسيطة.</p>
        <form class="hero-search" id="hero-search">
          <span aria-hidden="true">⌕</span>
          <input id="hero-search-input" type="search" value="${escapeHTML(state.search)}" placeholder="سيارة، شقة، موبايل..." aria-label="ابحث عن إعلان" />
          <select id="hero-city" aria-label="اختر المدينة">${cities.map((city) => `<option ${city === state.filters.city ? "selected" : ""}>${city}</option>`).join("")}</select>
          <button type="submit">ابدأ البحث <span aria-hidden="true">←</span></button>
        </form>
        <div class="hero-hints"><span>الأكثر بحثاً:</span><button data-search-term="سيارة">سيارة</button><button data-search-term="شقة">شقة</button><button data-search-term="iPhone">iPhone</button></div>
      </div>
      <div class="hero-art" aria-hidden="true">
        <div class="hero-orbit orbit-one"></div><div class="hero-orbit orbit-two"></div>
        <div class="hero-image-card hero-card-back"><img src="https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=600&q=80" alt="" /></div>
        <div class="hero-image-card hero-card-front"><img src="https://images.unsplash.com/photo-1621007947382-bb3c3994e3fb?auto=format&fit=crop&w=650&q=85" alt="" /><span class="hero-float-tag">✦ لقطة اليوم</span></div>
        <div class="hero-stat"><span class="stat-icon">↗</span><div><strong>١٠ آلاف+</strong><small>إعلان بانتظارك</small></div></div>
      </div>
      <div class="hero-decoration">✳</div>
    </section>

    <section class="content-section categories-section">
      ${sectionHeading("تصفّح حسب القسم", "كل اللي تحتاجه، مرتب بمكان واحد", '<button class="text-link" data-page="listings">كل الأقسام <span>←</span></button>')}
      <div class="category-grid">${categoriesHTML}</div>
    </section>

    <section class="content-section featured-section">
      ${sectionHeading("لقطات تستاهل", "اختيارات مميزة من إعلانات مجتمعنا", '<button class="text-link" data-page="listings">شاهد الكل <span>←</span></button>')}
      <div class="product-grid">${featured.map((listing) => productCard(listing, state.favorites)).join("")}</div>
    </section>

    <section class="seller-banner">
      <div><span class="eyebrow">عندك شيء ما تستخدمه؟</span><h2>خلّه يصير لقطة لغيرك.</h2><p>أضف إعلانك مجاناً، وخلي المشتري المناسب يوصلك.</p></div>
      <button class="post-button banner-button" data-page="add">أضف إعلانك الآن <span>←</span></button>
      <span class="banner-sparkle" aria-hidden="true">✦</span>
    </section>`;
}

function renderListings() {
  const listings = visibleListings();
  const categoryTabs = categories.map((category) => `
    <button class="filter-category ${state.category === category.id ? "is-selected" : ""}" data-category="${category.id}">${category.icon} ${category.label}</button>`).join("");
  return `
    <div class="page-intro">${sectionHeading("تصفّح الإعلانات", "اكتشف أشياء مميزة بالقرب منك", '<span class="result-count">١٠ آلاف+ إعلان</span>')}</div>
    <div class="category-filter-row">${categoryTabs}</div>
    <div class="listing-layout">
      <aside class="filter-panel">
        <div class="filter-title"><h3>فلترة النتائج</h3><button class="clear-filters" data-action="clear-filters">إعادة ضبط</button></div>
        <label class="field-label" for="filter-city">المدينة</label>
        <select id="filter-city">${cities.map((city) => `<option ${city === state.filters.city ? "selected" : ""}>${city}</option>`).join("")}</select>
        <label class="field-label" for="filter-condition">حالة المنتج</label>
        <select id="filter-condition">${["الكل", "جديد", "مستعمل"].map((item) => `<option ${item === state.filters.condition ? "selected" : ""}>${item}</option>`).join("")}</select>
        <span class="field-label">نطاق السعر (ل.س)</span>
        <div class="price-range"><input id="filter-min" type="number" min="0" placeholder="من" value="${escapeHTML(state.filters.min)}" /><span>—</span><input id="filter-max" type="number" min="0" placeholder="إلى" value="${escapeHTML(state.filters.max)}" /></div>
        <button class="apply-filters" data-action="apply-filters">عرض النتائج</button>
        <div class="nearby-note"><span>⌖</span><div><strong>تصفّح القريب منك</strong><small>تحديد الموقع يتوفر قريباً</small></div><span class="soon-pill">قريباً</span></div>
      </aside>
      <section class="results-area">
        <div class="results-toolbar"><span>عرض <strong>${listings.length}</strong> إعلان</span><label>ترتيب حسب <select id="sort-listings"><option value="newest" ${state.filters.sort === "newest" ? "selected" : ""}>الأحدث</option><option value="price-low" ${state.filters.sort === "price-low" ? "selected" : ""}>الأقل سعراً</option><option value="price-high" ${state.filters.sort === "price-high" ? "selected" : ""}>الأعلى سعراً</option></select></label></div>
        ${listings.length ? `<div class="product-grid">${listings.map((listing) => productCard(listing, state.favorites)).join("")}</div>` : emptyState("⌕", "ما لقينا نتائج", "جرّب تغيير كلمات البحث أو خيارات الفلترة.", '<button class="secondary-button" data-action="clear-filters">عرض كل الإعلانات</button>')}
      </section>
    </div>`;
}

function renderAdd() {
  if (!state.user) {
    return `
      <div class="form-page auth-required">
        ${emptyState("♙", "سجّل الدخول لنشر إعلانك", "إنشاء الحساب يساعدك على إدارة إعلاناتك والتواصل مع المهتمين.", '<button class="post-button" data-page="account">تسجيل الدخول أو إنشاء حساب</button>')}
      </div>`;
  }
  return `
    <div class="form-page">
      <div class="form-page-heading"><span class="eyebrow">خطوة بسيطة وتوصل للمشتري</span><h1>أضف إعلانك</h1><p>كل ما كانت معلوماتك أوضح، زادت فرصة البيع.</p></div>
      <form id="listing-form" class="listing-form">
        <div class="form-section"><div class="form-section-title"><span>١</span><div><h2>معلومات الإعلان</h2><p>عرّف الناس على الشيء اللي تعرضه</p></div></div>
          <label class="field-label" for="ad-title">عنوان الإعلان <em>*</em></label><input id="ad-title" name="title" maxlength="80" required placeholder="مثال: iPhone 15 Pro بحالة ممتازة" />
          <div class="form-two-col"><div><label class="field-label" for="ad-category">القسم <em>*</em></label><select id="ad-category" name="category" required>${categories.filter((item) => item.id !== "everything").map((item) => `<option value="${item.id}">${item.icon} ${item.label}</option>`).join("")}</select></div>
          <div><label class="field-label" for="ad-condition">حالة المنتج <em>*</em></label><select id="ad-condition" name="condition"><option>مستعمل</option><option>جديد</option></select></div></div>
          <div class="form-two-col"><div><label class="field-label" for="ad-price">السعر (ل.س) <em>*</em></label><input id="ad-price" name="price" type="number" min="1" required placeholder="مثال: 2500000" /></div>
          <div><label class="field-label" for="ad-city">المدينة <em>*</em></label><select id="ad-city" name="city">${cities.filter((city) => city !== "كل المدن").map((city) => `<option>${city}</option>`).join("")}</select></div></div>
          <label class="field-label" for="ad-description">وصف الإعلان <em>*</em></label><textarea id="ad-description" name="description" rows="5" maxlength="1000" required placeholder="اكتب تفاصيل تساعد المشتري ياخذ قراره..."></textarea>
          <label class="field-label" for="ad-images">صور الإعلان (حتى ٥ صور)</label><input id="ad-images" name="images" type="file" accept="image/jpeg,image/png,image/webp" multiple /><small class="field-hint">JPG أو PNG أو WebP، بحد أقصى ٥ ميغابايت للصورة.</small>
          <div id="ad-image-previews" class="image-preview-grid" aria-live="polite"></div>
          <label class="field-label" for="ad-image">أو رابط صورة (اختياري)</label><input id="ad-image" name="image" type="url" placeholder="https://..." /><small class="field-hint">عند اختيار صور من الجهاز، ستُستخدم بدلاً من الرابط.</small>
        </div>
        <div class="form-section"><div class="form-section-title"><span>٢</span><div><h2>معلومات التواصل</h2><p>ستظهر بيانات حسابك للمهتمين بإعلانك</p></div></div>
          <div class="seller-card"><div class="seller-avatar">${escapeHTML(state.user.name.slice(0, 1))}</div><div><strong>${escapeHTML(state.user.name)}</strong><small>${escapeHTML(state.user.phone)}</small></div><span class="seller-online">بيانات الحساب</span></div>
        </div>
        <div class="form-submit-row"><p>بالنشر، أنت توافق على إرشادات مجتمع لُقطة.</p><button class="post-button" type="submit">نشر الإعلان <span>←</span></button></div>
      </form>
    </div>`;
}

function renderAuth() {
  const registering = state.authMode === "register";
  return `
    <div class="auth-page">
      <div class="auth-card">
        <div class="auth-heading"><span class="brand-mark">ل</span><span class="eyebrow">حسابك في لُقطة</span><h1>${registering ? "أهلاً بك بيننا" : "رجعت لنا!"}</h1><p>${registering ? "أنشئ حساباً مجانياً لتبدأ البيع والشراء." : "سجّل دخولك لإدارة إعلاناتك ومتابعة لقطاتك."}</p></div>
        <div class="auth-tabs"><button class="${!registering ? "is-active" : ""}" data-auth-mode="login">تسجيل الدخول</button><button class="${registering ? "is-active" : ""}" data-auth-mode="register">حساب جديد</button></div>
        <form id="auth-form" data-auth-mode="${registering ? "register" : "login"}">
          ${registering ? '<label class="field-label" for="auth-name">الاسم الكامل</label><input id="auth-name" name="name" minlength="2" maxlength="50" required autocomplete="name" placeholder="مثال: أحمد محمد" />' : ""}
          <label class="field-label" for="auth-email">البريد الإلكتروني</label><input id="auth-email" name="email" type="email" required autocomplete="email" placeholder="name@example.com" dir="ltr" />
          ${registering ? '<label class="field-label" for="auth-phone">رقم الهاتف / واتساب</label><input id="auth-phone" name="phone" type="tel" required autocomplete="tel" placeholder="09xxxxxxxx" dir="ltr" />' : ""}
          <label class="field-label" for="auth-password">كلمة المرور</label><input id="auth-password" name="password" type="password" minlength="${registering ? "8" : "1"}" maxlength="128" required autocomplete="${registering ? "new-password" : "current-password"}" placeholder="${registering ? "٨ أحرف على الأقل" : "أدخل كلمة المرور"}" dir="ltr" />
          <button class="post-button auth-submit" type="submit">${registering ? "إنشاء الحساب" : "تسجيل الدخول"} <span>←</span></button>
        </form>
        <p class="auth-note">نحفظ بصمة آمنة لكلمة المرور ولا نخزن نصها الأصلي.</p>
      </div>
    </div>`;
}

function formatMessageTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ar-SY", {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function renderMessages() {
  const selected = state.conversations.find(
    (conversation) => conversation.id === state.activeConversationId,
  );
  const conversationList = state.conversations.map((conversation) => `
    <button class="conversation-item ${selected?.id === conversation.id ? "is-selected" : ""}" data-conversation="${escapeHTML(conversation.id)}">
      <img src="${escapeHTML(conversation.listing_image)}" alt="" />
      <span class="conversation-copy"><strong>${escapeHTML(conversation.counterpart_name)}</strong><small>${escapeHTML(conversation.listing_title)}</small><span>${escapeHTML(conversation.latest_message || "ابدأ المحادثة")}</span></span>
      <span class="conversation-end"><time>${formatMessageTime(conversation.latest_at)}</time>${conversation.unread_count ? `<b class="conversation-unread">${conversation.unread_count}</b>` : ""}</span>
    </button>`).join("");
  const messageRows = state.messages.map((message) => `
    <div class="message-row ${message.is_mine ? "is-mine" : ""}">
      <div class="message-bubble">${escapeHTML(message.body)}<time>${formatMessageTime(message.created_at)}</time></div>
    </div>`).join("");
  const messagePanel = selected ? `
    <section class="conversation-panel">
      <header class="conversation-header"><img src="${escapeHTML(selected.listing_image)}" alt="" /><div><strong>${escapeHTML(selected.counterpart_name)}</strong><small>${escapeHTML(selected.listing_title)}</small></div></header>
      <div class="message-history">${messageRows || '<p class="conversation-placeholder">أرسل أول رسالة حول هذا الإعلان.</p>'}</div>
      <form class="message-form" id="message-form"><textarea name="body" rows="2" maxlength="2000" required placeholder="اكتب رسالتك..."></textarea><button class="post-button" type="submit" aria-label="إرسال الرسالة">إرسال <span>←</span></button></form>
    </section>` : `
    <div class="conversation-empty">${emptyState("✉", "اختر محادثة", "ستظهر رسائلك مع البائعين هنا.")}</div>`;

  if (!state.conversations.length) {
    return emptyState("✉", "ما عندك محادثات بعد", "ابدأ محادثة من تفاصيل إعلان يخصّ بائعاً لديه حساب.", '<button class="secondary-button" data-page="listings">تصفّح الإعلانات</button>');
  }
  return `<div class="messages-layout"><aside class="conversation-list">${conversationList}</aside>${messagePanel}</div>`;
}

function renderAccount() {
  if (!state.user) return renderAuth();
  const mine = state.listings.filter((listing) => listing.owner === true);
  const showing = state.accountTab === "favorites"
    ? state.listings.filter((listing) => state.favorites.includes(listing.id))
    : mine;
  const cards = showing.map((listing) => productCard(listing, state.favorites)).join("");
  const accountContent = state.accountTab === "messages"
    ? renderMessages()
    : cards
      ? `<div class="product-grid">${cards}</div>`
      : emptyState(
        state.accountTab === "favorites" ? "♡" : "＋",
        state.accountTab === "favorites" ? "لسه ما حفظت إعلانات" : "ما عندك إعلانات لحد الآن",
        state.accountTab === "favorites"
          ? "اضغط على القلب بأي إعلان حتى ترجع له بسهولة."
          : "أضف أول إعلان، وخلي الناس تلاقي اللقطة اللي عندك.",
        state.accountTab === "favorites"
          ? '<button class="secondary-button" data-page="listings">تصفّح الإعلانات</button>'
          : '<button class="post-button" data-page="add">أضف إعلانك</button>',
      );
  return `
    <section class="account-hero"><div class="account-avatar">${escapeHTML(state.user.name.slice(0, 1))}</div><div><span class="eyebrow">أهلاً بك في لُقطة</span><h1>${escapeHTML(state.user.name)}</h1><p>${escapeHTML(state.user.email)}</p></div><button class="secondary-button edit-profile" data-action="logout">تسجيل الخروج</button></section>
    <div class="account-stats"><div><strong>${mine.length}</strong><span>إعلاناتي</span></div><div><strong>${state.favorites.length}</strong><span>المفضلة</span></div><div><strong id="unread-stat">${state.unreadCount}</strong><span>رسائل غير مقروءة</span></div></div>
    <div class="account-tabs"><button class="${state.accountTab === "my-listings" ? "is-active" : ""}" data-account-tab="my-listings">إعلاناتي <span>${mine.length}</span></button><button class="${state.accountTab === "favorites" ? "is-active" : ""}" data-account-tab="favorites">المفضلة <span>${state.favorites.length}</span></button><button id="messages-account-tab" class="${state.accountTab === "messages" ? "is-active" : ""}" data-account-tab="messages">الرسائل <span id="messages-tab-count">${state.unreadCount}</span></button></div>
    <section class="account-listings">${accountContent}</section>`;
}

function render() {
  const renderers = { home: renderHome, listings: renderListings, add: renderAdd, account: renderAccount };
  app.innerHTML = (renderers[state.page] || renderHome)();
  if (state.page === "add") renderImagePreviews();
  document.querySelectorAll("[data-page]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.page === state.page);
  });
  document.querySelector("#global-search").value = state.search;
  const avatar = document.querySelector("#account-avatar");
  if (avatar) avatar.textContent = state.user?.name.slice(0, 1) ?? "م";
  updateUnreadIndicators();
}

async function loadServerListings() {
  if (isStaticPreview) return;
  try {
    const response = await fetch("/api/listings");
    if (!response.ok) throw new Error(`GET /api/listings returned ${response.status}`);
    const listings = await response.json();
    const localOnlyListings = state.listings.filter(
      (listing) => listing.owner && String(listing.id).startsWith("local-"),
    );
    state.listings = [
      ...listings.map((listing) => ({
        ...listing,
        id: String(listing.id),
        sellerAccountId: listing.seller_account_id,
        owner: false,
      })),
      ...localOnlyListings,
    ];
    render();
    await loadAuthenticatedAccount();
  } catch (error) {
    console.error("تعذر تحميل الإعلانات من الخادم", error);
    showToast("الخادم غير متاح؛ تُعرض البيانات التجريبية المحلية");
  }
}

function openListing(id, imageIndex = 0) {
  const listing = state.listings.find((item) => item.id === id);
  if (!listing) return;
  const images = Array.isArray(listing.images) && listing.images.length
    ? listing.images
    : [listing.image];
  const selectedImageIndex = Math.min(Math.max(imageIndex, 0), images.length - 1);
  const saved = state.favorites.includes(id);
  const phone = listing.phone.replace(/\D/g, "");
  const whatsappText = encodeURIComponent(`مرحباً ${listing.seller}، أنا مهتم بإعلانك: ${listing.title}`);
  const messageAction = listing.sellerAccountId && !listing.owner
    ? `<button class="contact-button message-button" data-message-listing="${escapeHTML(id)}">${state.user ? "✉ أرسل رسالة" : "✉ سجّل الدخول للمراسلة"}</button>`
    : "";
  modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-modal>
      <section class="listing-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <button class="modal-close" data-close-modal aria-label="إغلاق">×</button>
        <div class="modal-image"><img src="${escapeHTML(images[selectedImageIndex])}" alt="${escapeHTML(listing.title)}" />${images.length > 1 ? `<div class="modal-image-thumbnails">${images.map((image, index) => `<button type="button" class="${index === selectedImageIndex ? "is-selected" : ""}" data-gallery-image="${index}" data-gallery-listing="${escapeHTML(id)}" aria-label="عرض الصورة ${index + 1}" aria-pressed="${index === selectedImageIndex}"><img src="${escapeHTML(image)}" alt="" /></button>`).join("")}</div>` : ""}${listing.featured ? '<span class="featured-badge">✦ مميّز</span>' : ""}</div>
        <div class="modal-content"><div class="modal-kicker">${escapeHTML(categoryNameSafe(listing.category))} <span>·</span> ${escapeHTML(listing.city)} <span>·</span> ${escapeHTML(listing.posted)}</div>
          <h2 id="modal-title">${escapeHTML(listing.title)}</h2><div class="modal-price">${formatPrice(listing.price)} <span class="condition-badge">${escapeHTML(listing.condition)}</span></div>
          <p class="modal-description">${escapeHTML(listing.description)}</p>
          <div class="seller-card"><div class="seller-avatar">${escapeHTML(listing.seller.slice(0, 1))}</div><div><strong>${escapeHTML(listing.seller)} ${listing.verified ? '<span class="verified-mark" title="بائع موثّق">✓</span>' : ""}</strong><small>عضو في لُقطة</small></div><span class="seller-online"><i></i> متاح</span></div>
          <div class="modal-actions"><a class="contact-button whatsapp-button" href="https://wa.me/${phone}?text=${whatsappText}" target="_blank" rel="noopener noreferrer">◉ راسل عبر واتساب</a><a class="contact-button call-button" href="tel:+${phone}">⌕ اتصال</a>${messageAction}<button class="modal-save ${saved ? "is-saved" : ""}" data-favorite="${escapeHTML(id)}">${saved ? "♥ محفوظ" : "♡ حفظ"}</button></div>
          ${listing.owner ? `<button class="feature-listing-button ${listing.featured ? "is-featured" : ""}" data-feature="${escapeHTML(id)}">${listing.featured ? "✦ إعلانك مميّز" : "✦ ميّز إعلانك"}</button>` : ""}
        </div>
      </section>
    </div>`;
  modalRoot.querySelector(".modal-close").focus();
}

function categoryNameSafe(id) {
  return categories.find((category) => category.id === id)?.label ?? "متنوع";
}

function toggleFavorite(id) {
  const nextFavorites = state.favorites.includes(id)
    ? state.favorites.filter((favorite) => favorite !== id)
    : [...state.favorites, id];
  if (!storage.write("luqta-favorites", nextFavorites)) return;
  state.favorites = nextFavorites;
  if (modalRoot.innerHTML) openListing(id);
  else render();
}

function saveLocalListing(listing) {
  const localListing = { ...listing, id: `local-${Date.now()}`, owner: true };
  const localListings = [
    ...state.listings.filter(
      (item) => item.owner && String(item.id).startsWith("local-"),
    ),
    localListing,
  ];
  if (!storage.write("luqta-listings", localListings)) return false;
  state.listings.unshift(localListing);
  return true;
}

function renderImagePreviews() {
  const previewRoot = document.querySelector("#ad-image-previews");
  if (!previewRoot) return;
  previewRoot.innerHTML = selectedAdImages.map(({ file, previewUrl }, index) => `
    <figure class="image-preview">
      <img src="${escapeHTML(previewUrl)}" alt="معاينة الصورة ${index + 1}" />
      <button type="button" data-remove-ad-image="${index}" aria-label="إزالة الصورة ${index + 1}">×</button>
      <figcaption>${escapeHTML(file.name)}</figcaption>
    </figure>`).join("");
}

function clearSelectedAdImages() {
  selectedAdImages.forEach(({ previewUrl }) => URL.revokeObjectURL(previewUrl));
  selectedAdImages = [];
}

function showPublishedListing(message) {
  clearSelectedAdImages();
  state.page = "account";
  state.accountTab = "my-listings";
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
  showToast(message);
}

async function submitListing(form) {
  if (isStaticPreview) {
    showPreviewNotice();
    return;
  }
  if (!state.user) {
    state.page = "account";
    render();
    showToast("سجّل الدخول قبل نشر الإعلان");
    return;
  }
  const values = new FormData(form);
  const listing = {
    title: String(values.get("title")).trim(),
    category: String(values.get("category")),
    city: String(values.get("city")),
    price: Number(values.get("price")),
    condition: String(values.get("condition")),
    posted: "الآن",
    featured: false,
    image: String(values.get("image")).trim() || "https://images.unsplash.com/photo-1494438639946-1ebd1d20bf85?auto=format&fit=crop&w=900&q=85",
    description: String(values.get("description")).trim(),
    seller: state.user.name,
    phone: state.user.phone,
    verified: false,
  };

  let response;
  try {
    if (selectedAdImages.length) {
      const uploadData = new FormData(form);
      uploadData.delete("images");
      selectedAdImages.forEach(({ file }) => uploadData.append("images", file));
      response = await fetch("/api/listings/with-images", {
        method: "POST",
        body: uploadData,
      });
    } else {
      response = await fetch("/api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(listing),
      });
    }
  } catch (error) {
    console.error("تعذر إرسال الإعلان إلى الخادم", error);
    if (selectedAdImages.length) {
      showToast("تعذر رفع الصور؛ لم يُنشر الإعلان");
      return;
    }
    if (saveLocalListing(listing)) {
      showPublishedListing("الخادم غير متاح؛ حُفظ الإعلان على هذا الجهاز فقط");
    }
    return;
  }

  const contentType = response.headers.get("content-type") || "";
  if (!response.ok && response.status === 404 && !contentType.includes("application/json")) {
    if (selectedAdImages.length) {
      showToast("رفع الصور يتطلب تشغيل خدمة API");
      return;
    }
    if (saveLocalListing(listing)) {
      showPublishedListing("واجهة المعاينة فقط؛ حُفظ الإعلان على هذا الجهاز");
    }
    return;
  }
  if (!response.ok) {
    const errorDetails = await response.text();
    console.error("رفض الخادم الإعلان", response.status, errorDetails);
    showToast(selectedAdImages.length
      ? "تعذر رفع الصور أو نشر الإعلان؛ تحقق من الملفات وحاول مجدداً"
      : "تعذر نشر الإعلان؛ تحقق من البيانات وحاول مجدداً");
    return;
  }

  const savedListing = await response.json();
  state.listings.unshift({ ...savedListing, id: String(savedListing.id), owner: true });
  showPublishedListing("تم نشر إعلانك وحفظه في قاعدة البيانات");
}

async function toggleFeatured(id) {
  const listing = state.listings.find((item) => item.id === id);
  if (!listing) return;
  const nextFeatured = !listing.featured;

  if (String(id).startsWith("local-")) {
    listing.featured = nextFeatured;
    const localListings = state.listings.filter(
      (item) => item.owner && String(item.id).startsWith("local-"),
    );
    if (!storage.write("luqta-listings", localListings)) {
      listing.featured = !nextFeatured;
      return;
    }
  } else {
    try {
      const response = await fetch(
        `/api/listings/${encodeURIComponent(id)}/featured`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ featured: nextFeatured }),
        },
      );
      if (!response.ok) {
        const details = await response.text();
        throw new Error(`PATCH failed (${response.status}): ${details}`);
      }
      const updatedListing = await response.json();
      listing.featured = updatedListing.featured;
    } catch (error) {
      console.error("تعذر تحديث تمييز الإعلان", error);
      showToast("تعذر تحديث تمييز الإعلان على الخادم");
      return;
    }
  }

  openListing(id);
  showToast(listing.featured ? "تم تمييز إعلانك" : "تم إلغاء تمييز الإعلان");
}

function updateUnreadIndicators() {
  const badge = document.querySelector("#message-unread-badge");
  if (badge) {
    badge.hidden = state.unreadCount === 0;
    badge.textContent = state.unreadCount > 9 ? "9+" : String(state.unreadCount);
  }
  const tabCount = document.querySelector("#messages-tab-count");
  if (tabCount) tabCount.textContent = String(state.unreadCount);
  const statCount = document.querySelector("#unread-stat");
  if (statCount) statCount.textContent = String(state.unreadCount);
}

async function loadInbox({ notify = false, renderPage = true } = {}) {
  if (isStaticPreview || !state.user) return false;
  try {
    const response = await fetch("/api/conversations");
    if (response.status === 401) {
      clearSession("انتهت صلاحية الجلسة؛ سجّل الدخول من جديد");
      return false;
    }
    if (!response.ok) {
      throw new Error(`GET /api/conversations returned ${response.status}`);
    }

    const previousUnread = state.unreadCount;
    state.conversations = await response.json();
    state.unreadCount = state.conversations.reduce(
      (total, conversation) => total + conversation.unread_count,
      0,
    );
    if (
      renderPage &&
      state.page === "account" &&
      state.accountTab === "messages"
    ) {
      render();
    } else {
      updateUnreadIndicators();
    }
    if (notify && state.unreadCount > previousUnread) {
      showToast("لديك رسالة جديدة");
    }
    return true;
  } catch (error) {
    console.error("تعذر تحديث صندوق الرسائل", error);
    if (renderPage) showToast("تعذر تحميل الرسائل من الخادم");
    return false;
  }
}

async function loadConversationMessages(conversationId) {
  try {
    const response = await fetch(
      `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
    );
    if (response.status === 401) {
      clearSession("انتهت صلاحية الجلسة؛ سجّل الدخول من جديد");
      return false;
    }
    if (!response.ok) {
      const details = await response.text();
      throw new Error(`GET messages returned ${response.status}: ${details}`);
    }
    state.activeConversationId = conversationId;
    state.messages = await response.json();
    await loadInbox({ renderPage: false });
    if (state.page === "account" && state.accountTab === "messages") render();
    return true;
  } catch (error) {
    console.error("تعذر تحميل المحادثة", error);
    showToast("تعذر تحميل المحادثة");
    return false;
  }
}

async function startConversation(listingId) {
  if (isStaticPreview) {
    showPreviewNotice();
    return;
  }
  if (!state.user) {
    modalRoot.innerHTML = "";
    state.page = "account";
    state.accountTab = "messages";
    state.authMode = "login";
    render();
    showToast("سجّل الدخول حتى تراسل البائع");
    return;
  }
  try {
    const response = await fetch("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listing_id: listingId }),
    });
    if (!response.ok) {
      const details = await response.json();
      showToast(typeof details.detail === "string" ? details.detail : "تعذر بدء المحادثة");
      return;
    }
    const conversation = await response.json();
    modalRoot.innerHTML = "";
    state.page = "account";
    state.accountTab = "messages";
    state.activeConversationId = conversation.id;
    await loadInbox({ renderPage: false });
    await loadConversationMessages(conversation.id);
  } catch (error) {
    console.error("تعذر بدء المحادثة", error);
    showToast("تعذر الاتصال بخدمة الرسائل");
  }
}

async function submitMessage(form) {
  if (isStaticPreview) {
    showPreviewNotice();
    return;
  }
  const body = String(new FormData(form).get("body")).trim();
  if (!body || !state.activeConversationId) return;
  try {
    const response = await fetch(
      `/api/conversations/${encodeURIComponent(state.activeConversationId)}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      },
    );
    if (!response.ok) {
      const details = await response.text();
      console.error("رفض الخادم الرسالة", response.status, details);
      showToast("تعذر إرسال الرسالة");
      return;
    }
    await loadConversationMessages(state.activeConversationId);
  } catch (error) {
    console.error("تعذر إرسال الرسالة", error);
    showToast("تعذر الاتصال بخدمة الرسائل");
  }
}

async function submitAuth(form) {
  if (isStaticPreview) {
    showPreviewNotice();
    return;
  }
  const values = new FormData(form);
  const registering = form.dataset.authMode === "register";
  const email = String(values.get("email")).trim();
  const password = String(values.get("password"));
  const endpoint = registering ? "/api/auth/register" : "/api/auth/login";
  const payload = { email, password };

  if (registering) {
    const rawPhone = String(values.get("phone")).trim();
    const phoneDigits = rawPhone.replace(/\D/g, "");
    if (
      !/^[+\d\s()-]{8,20}$/.test(rawPhone) ||
      phoneDigits.length < 8 ||
      phoneDigits.length > 15
    ) {
      showToast("تحقق من رقم الهاتف وأعد المحاولة");
      form.elements.phone.focus();
      return;
    }
    payload.name = String(values.get("name")).trim();
    payload.phone = normalizePhone(rawPhone);
  }

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    console.error("تعذر الاتصال بخدمة الحسابات", error);
    showToast("تعذر الاتصال بالخادم؛ حاول مجدداً");
    return;
  }

  if (!response.ok) {
    const details = await response.json();
    const message = typeof details.detail === "string"
      ? details.detail
      : "تحقق من البيانات المدخلة وحاول مجدداً";
    showToast(message);
    return;
  }

  state.user = await response.json();
  state.conversations = [];
  state.messages = [];
  state.activeConversationId = null;
  state.unreadCount = 0;
  state.page = "account";
  const accountLoaded = await loadAuthenticatedAccount();
  render();
  if (!accountLoaded) return;
  showToast(registering ? "تم إنشاء حسابك وتسجيل الدخول" : "تم تسجيل الدخول بنجاح");
}

async function logout() {
  try {
    const response = await fetch("/api/auth/logout", { method: "POST" });
    if (!response.ok) {
      throw new Error(`POST /api/auth/logout returned ${response.status}`);
    }
  } catch (error) {
    console.error("تعذر إنهاء جلسة الحساب على الخادم", error);
    showToast("تعذر تسجيل الخروج من الخادم؛ حاول مجدداً");
    return;
  }
  clearSession("تم تسجيل الخروج");
}

function setPage(page) {
  if (state.page === "add" && page !== "add") clearSelectedAdImages();
  state.page = page;
  if (page !== "listings") state.category = "everything";
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
  app.focus({ preventScroll: true });
}

document.addEventListener("click", (event) => {
  const removeImageButton = event.target.closest("[data-remove-ad-image]");
  if (removeImageButton) {
    const index = Number(removeImageButton.dataset.removeAdImage);
    if (Number.isInteger(index) && selectedAdImages[index]) {
      URL.revokeObjectURL(selectedAdImages[index].previewUrl);
      selectedAdImages.splice(index, 1);
      const fileInput = document.querySelector("#ad-images");
      if (fileInput) fileInput.value = "";
      renderImagePreviews();
    }
    return;
  }
  const galleryImageButton = event.target.closest("[data-gallery-image]");
  if (galleryImageButton) {
    event.stopPropagation();
    openListing(
      galleryImageButton.dataset.galleryListing,
      Number(galleryImageButton.dataset.galleryImage),
    );
    return;
  }
  const authModeButton = event.target.closest("button[data-auth-mode]");
  if (authModeButton) {
    state.authMode = authModeButton.dataset.authMode;
    render();
    return;
  }
  const pageButton = event.target.closest("[data-page]");
  if (pageButton) {
    event.preventDefault();
    setPage(pageButton.dataset.page);
    return;
  }
  const categoryButton = event.target.closest("[data-category]");
  if (categoryButton) {
    state.category = categoryButton.dataset.category;
    state.page = "listings";
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  const favoriteButton = event.target.closest("[data-favorite]");
  if (favoriteButton) {
    event.stopPropagation();
    toggleFavorite(favoriteButton.dataset.favorite);
    return;
  }
  const featureButton = event.target.closest("[data-feature]");
  if (featureButton) {
    event.stopPropagation();
    void toggleFeatured(featureButton.dataset.feature);
    return;
  }
  const messageListingButton = event.target.closest("[data-message-listing]");
  if (messageListingButton) {
    event.stopPropagation();
    void startConversation(messageListingButton.dataset.messageListing);
    return;
  }
  const conversationButton = event.target.closest("[data-conversation]");
  if (conversationButton) {
    state.accountTab = "messages";
    state.activeConversationId = conversationButton.dataset.conversation;
    void loadConversationMessages(state.activeConversationId);
    return;
  }
  const listingCard = event.target.closest("[data-open-listing]");
  if (listingCard) {
    openListing(listingCard.dataset.openListing);
    return;
  }
  const tab = event.target.closest("[data-account-tab]");
  if (tab) {
    state.accountTab = tab.dataset.accountTab;
    render();
    if (state.accountTab === "messages") void loadInbox({ renderPage: true });
    return;
  }
  const searchTerm = event.target.closest("[data-search-term]");
  if (searchTerm) {
    state.search = searchTerm.dataset.searchTerm;
    state.page = "listings";
    render();
    return;
  }
  const action = event.target.closest("[data-action]");
  if (action?.dataset.action === "open-messages") {
    state.page = "account";
    state.accountTab = "messages";
    render();
    if (state.user) void loadInbox({ renderPage: true });
    else showToast("سجّل الدخول حتى تستعرض رسائلك");
  } else if (action?.dataset.action === "clear-filters") {
    state.category = "everything";
    state.search = "";
    state.filters = { city: "كل المدن", condition: "الكل", sort: "newest", min: "", max: "" };
    render();
  } else if (action?.dataset.action === "apply-filters") {
    state.filters.min = document.querySelector("#filter-min").value;
    state.filters.max = document.querySelector("#filter-max").value;
    render();
  } else if (action?.dataset.action === "profile-toast") {
    showToast("تعديل الملف الشخصي سيتاح عند تفعيل الحسابات");
  } else if (action?.dataset.action === "logout") {
    void logout();
  }
  if (event.target.matches("[data-close-modal]")) modalRoot.innerHTML = "";
});

document.addEventListener("submit", (event) => {
  if (event.target.id === "header-search") {
    event.preventDefault();
    state.search = document.querySelector("#global-search").value;
    state.page = "listings";
    render();
  } else if (event.target.id === "hero-search") {
    event.preventDefault();
    state.search = document.querySelector("#hero-search-input").value;
    state.filters.city = document.querySelector("#hero-city").value;
    state.page = "listings";
    render();
  } else if (event.target.id === "listing-form") {
    event.preventDefault();
    void submitListing(event.target);
  } else if (event.target.id === "auth-form") {
    event.preventDefault();
    void submitAuth(event.target);
  } else if (event.target.id === "message-form") {
    event.preventDefault();
    void submitMessage(event.target);
  }
});

document.addEventListener("change", (event) => {
  if (event.target.id === "ad-images") {
    const files = Array.from(event.target.files || []);
    const unsupported = files.find((file) =>
      !["image/jpeg", "image/png", "image/webp"].includes(file.type),
    );
    const oversized = files.find((file) => file.size > 5 * 1024 * 1024);
    if (files.length > 5 || unsupported || oversized) {
      event.target.value = "";
      showToast(files.length > 5
        ? "يمكنك اختيار ٥ صور كحد أقصى"
        : unsupported
          ? "اختر صور JPG أو PNG أو WebP فقط"
          : "يجب ألا يتجاوز حجم الصورة ٥ ميغابايت");
      return;
    }
    clearSelectedAdImages();
    selectedAdImages = files.map((file) => ({
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    renderImagePreviews();
  } else if (event.target.id === "filter-city") {
    state.filters.city = event.target.value;
    render();
  } else if (event.target.id === "filter-condition") {
    state.filters.condition = event.target.value;
    render();
  } else if (event.target.id === "sort-listings") {
    state.filters.sort = event.target.value;
    render();
  }
});

document.addEventListener("error", (event) => {
  if (event.target instanceof HTMLImageElement && !event.target.dataset.fallback) {
    event.target.dataset.fallback = "true";
    event.target.src = new URL("../no-image.svg", import.meta.url).href;
  }
}, true);

document.querySelector("#theme-toggle").addEventListener("click", () => {
  document.body.classList.toggle("dark-mode");
  storage.write("luqta-dark-mode", document.body.classList.contains("dark-mode"));
});

if (storage.read("luqta-dark-mode", false)) document.body.classList.add("dark-mode");
render();
void loadServerListings();
void loadAuthenticatedAccount();
window.setInterval(() => {
  if (state.user) void loadInbox({ notify: true, renderPage: false });
}, 30000);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    const serviceWorkerUrl = new URL("../sw.js", import.meta.url);
    navigator.serviceWorker.register(serviceWorkerUrl).catch((error) => {
      console.error("تعذر تجهيز لُقطة للتثبيت على الجهاز", error);
    });
  });
}
