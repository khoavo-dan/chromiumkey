(function () {
  let active = false;
  let typed = "";
  let items = [];
  let filtered = [];
  let selectedIdx = 0;
  let container = null;
  let inputDisplay = null;
  let highlightOverlay = null;
  let previousFocus = null;

  function stripDiacritics(s) {
    return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");
  }

  function isInViewport(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (rect.bottom < 0 || rect.top > vh) return false;
    if (rect.right < 0 || rect.left > vw) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    return true;
  }

  function getTargetElements() {
    const selectors = [
      'a[href]',
      'input[type="search"]', 'input[type="text"]', 'input:not([type])',
      'input[type="url"]', 'input[type="email"]',
      'textarea', '[role="searchbox"]', '[role="search"] input',
      '[contenteditable="true"]',
      'button', 'select',
      '[role="button"]', '[role="link"]', '[role="tab"]',
      '[onclick]', '[tabindex]'
    ];
    const all = document.querySelectorAll(selectors.join(","));
    const visible = [];
    for (const el of all) {
      if (isInViewport(el)) visible.push(el);
    }
    return visible;
  }

  function getElementText(el) {
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") {
      return el.placeholder || el.getAttribute("aria-label") || el.name || el.type || "";
    }
    if (tag === "SELECT") {
      const selected = el.options[el.selectedIndex];
      return selected ? selected.text : el.getAttribute("aria-label") || "";
    }
    // Try visible text first
    let text = (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
    if (text) return text;
    // Fallback: aria-label, title, alt on child img
    text = el.getAttribute("aria-label") || el.title || "";
    if (text) return text.trim();
    const img = el.querySelector("img[alt]");
    if (img && img.alt) return img.alt.trim();
    // Last resort: readable part of the URL
    const href = getElementHref(el);
    if (href) {
      try {
        const url = new URL(href);
        const path = decodeURIComponent(url.pathname).replace(/\//g, " ").trim();
        return path || url.hostname;
      } catch (_) {
        return href;
      }
    }
    return el.getAttribute("role") || tag.toLowerCase();
  }

  function getDisplayText(text, maxLen) {
    if (text.length <= maxLen) return text;
    return text.substring(0, maxLen) + "…";
  }

  function getElementHref(el) {
    if (el.tagName === "A" && el.href) return el.href;
    const parentLink = el.closest("a[href]");
    if (parentLink) return parentLink.href;
    return null;
  }

  function scoreElement(el) {
    let score = 0;
    const tag = el.tagName;
    const role = el.getAttribute("role") || "";
    const type = (el.getAttribute("type") || "").toLowerCase();

    if (type === "search" || role === "searchbox" || el.closest('[role="search"]')) score += 100;

    if (tag === "A" && el.href) {
      const parent = el.closest(
        '[role="main"], main, #content, #main, .main-content, ' +
        '#search, .search-results, .results, ' +
        '#contents, .video-list, .feed, .stream, ' +
        '[data-testid="primaryColumn"]'
      );
      if (parent) {
        score += 80;
        const fontSize = parseFloat(window.getComputedStyle(el).fontSize);
        if (fontSize >= 18) score += 20;
        const rect = el.getBoundingClientRect();
        if (rect.height > 40) score += 10;
      } else {
        score += 30;
      }
    }

    if ((tag === "BUTTON" || role === "button") && el.closest('[role="main"], main, #content, #main')) {
      score += 50;
    } else if (tag === "BUTTON" || role === "button") {
      score += 20;
    }

    if ((tag === "INPUT" || tag === "TEXTAREA") && type !== "search") score += 40;

    if (el.closest('nav, header, [role="navigation"], [role="banner"], footer, [role="contentinfo"]')) {
      score -= 30;
    }

    const rect = el.getBoundingClientRect();
    const vh = window.innerHeight;
    const centerDist = Math.abs((rect.top + rect.height / 2) - vh / 2) / vh;
    score -= centerDist * 15;

    return score;
  }

  function buildItems(elements) {
    // Rank
    const ranked = elements
      .map(el => ({ el, score: scoreElement(el) }))
      .sort((a, b) => b.score - a.score)
      .map(item => item.el);

    // Deduplicate by link
    const seen = new Map();
    const groups = [];
    for (const el of ranked) {
      const href = getElementHref(el);
      if (href) {
        if (seen.has(href)) {
          seen.get(href).siblings.push(el);
        } else {
          const entry = { el, siblings: [el] };
          seen.set(href, entry);
          groups.push(entry);
        }
      } else {
        groups.push({ el, siblings: [el] });
      }
    }

    return groups.map(function (g) {
      const text = getElementText(g.el);
      // Merged center of siblings
      let top = Infinity, left = Infinity, bottom = -Infinity, right = -Infinity;
      for (const s of g.siblings) {
        const r = s.getBoundingClientRect();
        if (r.top < top) top = r.top;
        if (r.left < left) left = r.left;
        if (r.bottom > bottom) bottom = r.bottom;
        if (r.right > right) right = r.right;
      }
      return {
        el: g.el,
        siblings: g.siblings,
        text: text,
        searchText: stripDiacritics(text).toLowerCase(),
        cx: window.scrollX + (left + right) / 2,
        cy: window.scrollY + (top + bottom) / 2,
        labelEl: null
      };
    });
  }

  function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function highlightText(text, query) {
    if (!query) return escapeHtml(getDisplayText(text, 40));
    const normText = stripDiacritics(text).toLowerCase();
    const normQuery = stripDiacritics(query).toLowerCase();
    const idx = normText.indexOf(normQuery);
    if (idx === -1) return escapeHtml(getDisplayText(text, 40));
    // Map normalized index back to original string position
    // Characters may differ in length after NFD normalize, so map char by char
    let origStart = 0, origEnd = 0, normPos = 0;
    for (let i = 0; i < text.length && normPos < idx + normQuery.length; i++) {
      const normChar = stripDiacritics(text[i]).toLowerCase();
      if (normPos === idx) origStart = i;
      normPos += normChar.length;
      if (normPos >= idx + normQuery.length) { origEnd = i + 1; break; }
    }
    const before = text.substring(0, origStart);
    const match = text.substring(origStart, origEnd);
    const after = text.substring(origEnd);
    return escapeHtml(getDisplayText(before, 15))
      + "<b style='color:#dc2626'>" + escapeHtml(match) + "</b>"
      + escapeHtml(getDisplayText(after, 25));
  }

  function showLabels() {
    const elements = getTargetElements();
    if (elements.length === 0) return;

    items = buildItems(elements);
    if (items.length === 0) return;

    container = document.createElement("div");
    container.className = "hotkey-label-container";
    document.body.appendChild(container);

    for (const item of items) {
      const label = document.createElement("span");
      label.className = "hotkey-label hotkey-label-dot";
      label.style.left = item.cx + "px";
      label.style.top = item.cy + "px";
      label.style.transform = "translate(-50%, -50%)";
      container.appendChild(label);
      item.labelEl = label;
    }

    // Input indicator at top center
    inputDisplay = document.createElement("div");
    inputDisplay.className = "hotkey-input-display";
    container.appendChild(inputDisplay);
    inputDisplay.style.display = "none";

    filtered = items.slice();
    selectedIdx = 0;
    active = true;
    typed = "";
    // Blur any focused input so keystrokes go to hotkey filter
    if (document.activeElement && document.activeElement !== document.body) {
      previousFocus = document.activeElement;
      document.activeElement.blur();
    }
    updateSelection();
  }

  function hideLabels(restoreFocus) {
    clearDirHints();
    if (container) {
      container.remove();
      container = null;
    }
    if (restoreFocus && previousFocus) {
      previousFocus.focus();
    }
    items = [];
    filtered = [];
    selectedIdx = 0;
    active = false;
    typed = "";
    inputDisplay = null;
    highlightOverlay = null;
    previousFocus = null;
  }

  function filterItems() {
    const query = stripDiacritics(typed).toLowerCase();
    filtered = [];

    for (const item of items) {
      if (!query || item.searchText.includes(query)) {
        item.labelEl.style.display = "";
        if (query) {
          item.labelEl.classList.remove("hotkey-label-dot");
          item.labelEl.innerHTML = highlightText(item.text, typed);
        } else {
          item.labelEl.classList.add("hotkey-label-dot");
          item.labelEl.innerHTML = "";
        }
        filtered.push(item);
      } else {
        item.labelEl.style.display = "none";
      }
    }

    // Reset selection
    if (selectedIdx >= filtered.length) selectedIdx = 0;

    // Show typed text
    if (inputDisplay) {
      if (typed) {
        inputDisplay.style.display = "";
        inputDisplay.textContent = typed;
      } else {
        inputDisplay.style.display = "none";
      }
    }

    updateSelection();

    // Auto-activate if only one left
    if (filtered.length === 1) {
      activateElement(filtered[0].el);
    }
  }

  let dirHints = [];

  function updateSelection() {
    for (let i = 0; i < filtered.length; i++) {
      const label = filtered[i].labelEl;
      if (i === selectedIdx) {
        label.classList.add("hotkey-label-selected");
      } else {
        label.classList.remove("hotkey-label-selected");
      }
    }
    updateDirectionHints();
    updateHighlight();
  }

  function clearDirHints() {
    for (const el of dirHints) el.remove();
    dirHints = [];
  }

  function updateDirectionHints() {
    clearDirHints();
    if (filtered.length < 2 || !container) return;
    const directions = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
    const shown = new Set();
    for (const dir of directions) {
      const idx = findNearest(dir);
      if (idx === selectedIdx || shown.has(idx)) continue;
      shown.add(idx);
      const item = filtered[idx];
      const r = item.el.getBoundingClientRect();
      const hint = document.createElement("div");
      hint.className = "hotkey-dir-hint";
      hint.style.left = (window.scrollX + r.left - 2) + "px";
      hint.style.top = (window.scrollY + r.top - 2) + "px";
      hint.style.width = (r.width + 4) + "px";
      hint.style.height = (r.height + 4) + "px";
      container.appendChild(hint);
      dirHints.push(hint);
    }
  }

  function updateHighlight() {
    if (!highlightOverlay) {
      highlightOverlay = document.createElement("div");
      highlightOverlay.className = "hotkey-highlight";
      container.appendChild(highlightOverlay);
    }

    if (filtered.length === 0 || !filtered[selectedIdx]) {
      highlightOverlay.style.display = "none";
      return;
    }

    // Cover all siblings (deduplicated elements) of the selected item
    const item = filtered[selectedIdx];
    const siblings = item.siblings || [item.el];
    let top = Infinity, left = Infinity, bottom = -Infinity, right = -Infinity;
    for (const el of siblings) {
      const r = el.getBoundingClientRect();
      if (r.top < top) top = r.top;
      if (r.left < left) left = r.left;
      if (r.bottom > bottom) bottom = r.bottom;
      if (r.right > right) right = r.right;
    }

    highlightOverlay.style.display = "";
    highlightOverlay.style.left = (window.scrollX + left - 3) + "px";
    highlightOverlay.style.top = (window.scrollY + top - 3) + "px";
    highlightOverlay.style.width = (right - left + 6) + "px";
    highlightOverlay.style.height = (bottom - top + 6) + "px";
  }

  function activateElement(el) {
    hideLabels();
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.contentEditable === "true" || el.getAttribute("role") === "searchbox") {
      el.focus();
    } else {
      el.click();
    }
  }

  function findNearest(direction) {
    if (filtered.length === 0) return 0;
    const cur = filtered[selectedIdx];
    const cr = cur.el.getBoundingClientRect();
    const isHoriz = direction === "ArrowLeft" || direction === "ArrowRight";
    const isPositive = direction === "ArrowDown" || direction === "ArrowRight";

    let bestIdx = -1;
    let bestDist = Infinity;
    let bestArea = 0;

    for (let i = 0; i < filtered.length; i++) {
      if (i === selectedIdx) continue;
      const r = filtered[i].el.getBoundingClientRect();

      // Edge-to-edge distances
      let primary, cross;
      if (isHoriz) {
        primary = isPositive ? (r.left - cr.right) : (cr.left - r.right);
        // Cross-axis: gap between vertical spans (0 if overlapping)
        cross = Math.max(0, r.top - cr.bottom, cr.top - r.bottom);
      } else {
        primary = isPositive ? (r.top - cr.bottom) : (cr.top - r.bottom);
        cross = Math.max(0, r.left - cr.right, cr.left - r.right);
      }

      if (primary < 0) continue;

      // Cone: primary gap must be >= cross gap
      if (cross > primary) continue;

      const area = r.width * r.height;
      const dist = primary + cross;
      // At same distance, prefer bigger element
      if (dist < bestDist || (dist === bestDist && area > bestArea)) {
        bestDist = dist;
        bestArea = area;
        bestIdx = i;
      }
    }

    // Widen: drop cone check if nothing found
    if (bestIdx === -1) {
      bestArea = 0;
      for (let i = 0; i < filtered.length; i++) {
        if (i === selectedIdx) continue;
        const r = filtered[i].el.getBoundingClientRect();

        let primary, cross;
        if (isHoriz) {
          primary = isPositive ? (r.left - cr.right) : (cr.left - r.right);
          cross = Math.max(0, r.top - cr.bottom, cr.top - r.bottom);
        } else {
          primary = isPositive ? (r.top - cr.bottom) : (cr.top - r.bottom);
          cross = Math.max(0, r.left - cr.right, cr.left - r.right);
        }

        if (primary < 0) continue;

        const area = r.width * r.height;
        const dist = primary + cross;
        if (dist < bestDist || (dist === bestDist && area > bestArea)) {
          bestDist = dist;
          bestArea = area;
          bestIdx = i;
        }
      }
    }

    // Last fallback: wrap in list order
    if (bestIdx === -1) {
      if (isPositive) {
        bestIdx = (selectedIdx + 1) % filtered.length;
      } else {
        bestIdx = (selectedIdx - 1 + filtered.length) % filtered.length;
      }
    }
    return bestIdx;
  }

  let altPressTime = 0;
  let altWasCombo = false;
  let windowBlurred = false;

  window.addEventListener("blur", function () {
    windowBlurred = true;
  });

  document.addEventListener("keydown", function (e) {
    if (e.key === "Alt") {
      altPressTime = Date.now();
      altWasCombo = false;
      windowBlurred = false;
      return;
    }

    if (e.altKey || altPressTime > 0) {
      altWasCombo = true;
    }

    if (!active) return;

    if (e.key === "Escape") {
      hideLabels(true);
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      if (filtered.length > 1) {
        selectedIdx = findNearest(e.key);
        updateSelection();
        scrollLabelIntoView(filtered[selectedIdx].labelEl);
      }
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (filtered.length > 0 && filtered[selectedIdx]) {
        activateElement(filtered[selectedIdx].el);
      }
      return;
    }

    if (e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      if (typed.length > 0) {
        typed = typed.slice(0, -1);
        filterItems();
      }
      return;
    }

    // Printable character
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      typed += e.key;
      filterItems();
    }
  }, true);

  function scrollLabelIntoView(labelEl) {
    const rect = labelEl.getBoundingClientRect();
    const vh = window.innerHeight;
    if (rect.top < 0 || rect.bottom > vh) {
      window.scrollBy(0, rect.top - vh / 2);
    }
  }

  document.addEventListener("keyup", function (e) {
    if (e.key === "Alt") {
      const duration = Date.now() - altPressTime;
      altPressTime = 0;
      if (!altWasCombo && !windowBlurred && duration < 400) {
        if (active) {
          hideLabels(true);
        } else {
          showLabels();
        }
      }
      altWasCombo = false;
      windowBlurred = false;
    }
  }, true);
})();
