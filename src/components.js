import { categoryName, formatPrice } from "./data.js";

export function escapeHTML(value = "") {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

export function productCard(listing, favorites = []) {
  const saved = favorites.includes(listing.id);
  return `
    <article class="product-card" data-open-listing="${escapeHTML(listing.id)}">
      <div class="product-image-wrap">
        <img class="product-image" src="${escapeHTML(listing.image)}" alt="${escapeHTML(listing.title)}" loading="lazy" />
        ${listing.featured ? '<span class="featured-badge">✦ مميّز</span>' : ""}
        <span class="condition-badge">${escapeHTML(listing.condition)}</span>
        <button class="favorite-button ${saved ? "is-saved" : ""}" data-favorite="${escapeHTML(listing.id)}" aria-label="${saved ? "إزالة من المفضلة" : "أضف إلى المفضلة"}" aria-pressed="${saved}">${saved ? "♥" : "♡"}</button>
      </div>
      <div class="product-info">
        <div class="product-category">${escapeHTML(categoryName(listing.category))}</div>
        <h3>${escapeHTML(listing.title)}</h3>
        <p class="product-price">${formatPrice(listing.price)}</p>
        <div class="product-meta"><span>⌖ ${escapeHTML(listing.city)}</span><span>${escapeHTML(listing.posted)}</span></div>
      </div>
    </article>`;
}

export function sectionHeading(title, subtitle, action = "") {
  return `
    <div class="section-heading">
      <div><h2>${title}</h2><p>${subtitle}</p></div>
      ${action}
    </div>`;
}

export function emptyState(icon, title, copy, action = "") {
  return `
    <div class="empty-state">
      <span class="empty-icon" aria-hidden="true">${icon}</span>
      <h3>${title}</h3><p>${copy}</p>${action}
    </div>`;
}
