import { auth, db, googleProvider } from "./firebase-init.js";
import {
  signInWithRedirect,
  getRedirectResult,
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  query,
  where,
  limit,
  onSnapshot,
  writeBatch,
  arrayUnion,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
console.log("わが家の倉庫: 読み込み完了");

// 個人利用版(ログイン導入前)で使っていたlocalStorageのキー。
// 家族グループを新規作成した直後にだけ一度読み込み、Firestoreへ移行する(migrateLegacyItemsIfAny参照)。
const LEGACY_STORAGE_KEY = "mira-app:items";

function readLegacyLocalItems() {
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (error) {
    console.error("個人利用版データの読み込みに失敗しました", error);
    return [];
  }
}

// さらに古いバージョン(カテゴリ管理機能・アイコン使い回し履歴)のデータが残っていれば削除する
localStorage.removeItem("mira-app:categories");
localStorage.removeItem("mira-app:icon-history");

// アイテム一覧はFirestoreの onSnapshot から供給される。直接書き換えず、常にFirestore経由で更新する。
let items = [];

// カテゴリ（固定3種。アプリ内での追加・編集はできない）
// レトロポップ配色: 淡い背景(bg) + 同系色の濃いめ文字(color)の組み合わせ
// (食品=チェリー、日用品=空色、その他=ミント)
// tileBg は画像未設定時の画像カードの背景。バッジ(bg)が埋もれないよう一段淡くしている
const CATEGORIES = [
  { name: "食品", label: "食", bg: "#ffd0d4", color: "#c1121f", tileBg: "#ffe8ea" },
  { name: "日用品", label: "日", bg: "#cdeffc", color: "#0b6f99", tileBg: "#e6f7fe" },
  { name: "その他", label: "他", bg: "#d4f5ec", color: "#137a63", tileBg: "#e8faf4" }, // 在庫切れ時のグレーアウト表示と紛らわしくならないよう、グレー以外の色にしている
];
// 万一、CATEGORIESに無い値が付いたアイテムがあった場合のフォールバック表示
const DEFAULT_CATEGORY_BADGE = { label: "他", bg: "#e8ebf3", color: "#4c5a7a", tileBg: "#f3f5f9" };

// 画像未設定時の画像カード(頭文字表示)を、カテゴリの色で塗る
function applyCategoryTileColors(el, categoryName) {
  const category = getCategoryBadge(categoryName);
  el.style.backgroundColor = category.tileBg;
  el.style.color = category.color;
}

function getCategoryBadge(categoryName) {
  const category = CATEGORIES.find((c) => c.name === categoryName);
  return category || DEFAULT_CATEGORY_BADGE;
}

function getCategoryOrderIndex(categoryName) {
  const index = CATEGORIES.findIndex((c) => c.name === categoryName);
  return index === -1 ? CATEGORIES.length : index;
}

// カテゴリ内の並び順。よみがながあればよみがな、なければアイテム名で並べる。
// ①ひらがな・カタカナ(あいうえお順) → ②よみがなの無い漢字(JIS規格の漢字の順)
// → ③アルファベット(ABC順。その後ろに数字・記号) → ④画像のみ(アイテム名なし)
const nameCollator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });
const KANA_START = /^[\u3041-\u309f\u30a0-\u30ff\uff66-\uff9f]/;
const KANJI_START = /^[\p{Script=Han}々〆]/u;
const LATIN_START = /^\p{Script=Latin}/u;

function getSortKey(item) {
  return ((item.reading || "").trim() || (item.name || "").trim());
}

function getNameGroup(key) {
  if (!key) return 4; // ④画像のみ
  if (KANA_START.test(key)) return 0; // ①ひらがな・カタカナ
  if (KANJI_START.test(key)) return 1; // ②よみがなの無い漢字
  if (LATIN_START.test(key)) return 2; // ③アルファベット
  return 3; // ③のうち、アルファベットの後ろに並べる数字・記号
}

// よみ(①〜④)だけで並べる。倉庫画面で使う
function compareItemsByName(a, b) {
  const keyA = getSortKey(a);
  const keyB = getSortKey(b);
  const byGroup = getNameGroup(keyA) - getNameGroup(keyB);
  if (byGroup !== 0) return byGroup;
  return (
    nameCollator.compare(keyA, keyB) ||
    nameCollator.compare(a.name || "", b.name || "") ||
    String(a.id).localeCompare(String(b.id))
  );
}

// カテゴリ(食品→日用品→その他)の順に揃え、その中をよみ順に並べる。買い物リストで使う
function compareItems(a, b) {
  const byCategory = getCategoryOrderIndex(a.category) - getCategoryOrderIndex(b.category);
  return byCategory !== 0 ? byCategory : compareItemsByName(a, b);
}

const STATUS_OPTIONS = [
  { value: "in_stock", label: "在庫あり" },
  { value: "need_to_buy", label: "在庫切れ・要購入" },
];

const ALL_CATEGORIES_LABEL = "すべて";

function getCategoryTabs() {
  return [ALL_CATEGORIES_LABEL, ...CATEGORIES.map((c) => c.name)];
}

let currentCategory = ALL_CATEGORIES_LABEL; // 初期表示は「すべて」タブ

function getFilteredItems() {
  if (currentCategory === ALL_CATEGORIES_LABEL) {
    // 「すべて」タブはカテゴリを区別せず、よみ順(①〜④)だけで並べる
    return [...items].sort(compareItemsByName);
  }
  return items.filter((item) => item.category === currentCategory).sort(compareItemsByName);
}

function renderCategoryTabs() {
  const tabs = getCategoryTabs();
  if (!tabs.includes(currentCategory)) {
    currentCategory = ALL_CATEGORIES_LABEL;
  }

  const container = document.getElementById("category-tabs");
  container.innerHTML = "";

  for (const category of tabs) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className =
      "category-tabs__item" +
      (category === currentCategory ? " is-active" : "");
    tab.textContent = category;
    tab.addEventListener("click", () => {
      if (category === currentCategory) return;
      currentCategory = category;
      renderCategoryTabs();
      renderItemList(getFilteredItems());
    });
    container.appendChild(tab);
  }
}

// 一覧上部の操作ヒント。編集モード中(タップ=編集になる)と、表示するアイテムが無い時は隠す
function updateHomeHint() {
  document.getElementById("home-hint").hidden = isEditMode || getFilteredItems().length === 0;
}

function renderItemList(itemsToRender) {
  updateHomeHint();
  const container = document.getElementById("item-list");
  container.innerHTML = "";

  // 3つずつ1段にまとめ、各段の下に棚板を敷いて棚のように見せる
  const ITEMS_PER_SHELF = 3;
  for (let i = 0; i < itemsToRender.length; i += ITEMS_PER_SHELF) {
    const shelf = document.createElement("div");
    shelf.className = "item-shelf";
    const grid = document.createElement("div");
    grid.className = "item-grid";
    for (const item of itemsToRender.slice(i, i + ITEMS_PER_SHELF)) {
      grid.appendChild(renderItemTile(item));
    }
    const board = document.createElement("div");
    board.className = "item-shelf__board";
    shelf.append(grid, board);
    container.appendChild(shelf);
  }
}

async function toggleItemStatus(item) {
  const newStatus = item.status === "in_stock" ? "need_to_buy" : "in_stock";
  try {
    await updateDoc(doc(db, "families", currentFamilyId, "items", item.id), {
      status: newStatus,
      updatedAt: serverTimestamp(),
      updatedBy: currentUser.uid,
    });
  } catch (error) {
    console.error("在庫状態の更新に失敗しました", error);
    showSyncErrorSheet();
  }
}

// アイコン画像(iconUrl)が設定されていればそれを、無ければ頭文字を表示する共通処理
function setIconVisual(el, { iconUrl, name }) {
  el.innerHTML = "";
  if (iconUrl) {
    const img = document.createElement("img");
    img.src = iconUrl;
    img.alt = "";
    el.appendChild(img);
  } else {
    el.textContent = name.charAt(0);
  }
}

// 編集モード中は、画像・アイテム名カードのどちらをタップしても
// 在庫切替/メモ表示ではなく編集画面を開く。1件編集画面を開いた時点で自動的に抜ける。
let isEditMode = false;
let editModeToastTimer = null;

// 案内トーストをふわっと表示し、3秒後に自動でフェードアウトさせる
function showEditModeToast() {
  const toast = document.getElementById("edit-mode-toast");
  clearTimeout(editModeToastTimer);
  toast.hidden = false;
  void toast.offsetWidth; // 直前にhiddenを解除した直後でもtransitionが発火するよう強制的に再描画させる
  toast.classList.add("is-visible");

  editModeToastTimer = setTimeout(() => {
    toast.classList.remove("is-visible");
    setTimeout(() => {
      toast.hidden = true;
    }, 250); // フェードアウトのtransition(0.25s)が終わってから非表示にする
  }, 3000);
}

function hideEditModeToast() {
  clearTimeout(editModeToastTimer);
  const toast = document.getElementById("edit-mode-toast");
  toast.classList.remove("is-visible");
  toast.hidden = true;
}

function setEditMode(value) {
  isEditMode = value;
  document.getElementById("edit-mode-btn").classList.toggle("is-active", isEditMode);
  document.getElementById("screen-home").classList.toggle("is-edit-mode", isEditMode);

  const icon = document.getElementById("edit-mode-btn-icon");
  const label = document.getElementById("edit-mode-btn-label");
  icon.textContent = isEditMode ? "undo" : "edit";
  icon.classList.toggle("home-toolbar__icon--bold", isEditMode);
  label.textContent = isEditMode ? "倉庫に戻る" : "編集";
  updateHomeHint();

  if (isEditMode) {
    showEditModeToast();
  } else {
    hideEditModeToast();
  }
}

// 編集モード中は引数のアクション(在庫切替/メモ表示)の代わりに編集画面を開く共通処理
function handleTileZoneClick(item, normalAction) {
  if (isEditMode) {
    setEditMode(false);
    openItemForm(item);
    return;
  }
  normalAction();
}

function renderItemTile(item) {
  const tile = document.createElement("div");
  tile.className = "item-tile";

  const iconWrap = document.createElement("div");
  iconWrap.className = "item-tile__icon-wrap";
  iconWrap.addEventListener("click", () => {
    handleTileZoneClick(item, () => toggleItemStatus(item));
  });

  const icon = document.createElement("div");
  icon.className =
    "item-tile__icon" +
    (item.status === "need_to_buy" ? " item-tile__icon--out-of-stock" : "");
  setIconVisual(icon, item);
  applyCategoryTileColors(icon, item.category);

  const categoryBadge = getCategoryBadge(item.category);
  const badge = document.createElement("span");
  badge.className = "item-tile__category-badge";
  badge.style.backgroundColor = categoryBadge.bg;
  badge.style.color = categoryBadge.color;
  badge.textContent = categoryBadge.label;

  iconWrap.append(icon, badge);

  // メモがあるアイテムは、カテゴリバッジの右隣にメモアイコンを並べる
  if (item.memo) {
    const memoIndicator = document.createElement("span");
    memoIndicator.className = "item-tile__memo-indicator material-symbols-rounded";
    memoIndicator.textContent = "sticky_note_2";
    iconWrap.appendChild(memoIndicator);
  }

  const name = document.createElement("div");
  name.className = "item-tile__name";
  // アイテム名のタップは編集モード中だけ使う(編集画面を開く)。通常時は何もしない
  name.addEventListener("click", () => {
    handleTileZoneClick(item, () => {});
  });

  const nameText = document.createElement("span");
  nameText.className = "item-tile__name-text";
  nameText.textContent = item.name;
  nameText.title = item.name; // 省略表示時に長押し/ホバーで全文を確認できるように

  name.appendChild(nameText);

  tile.append(iconWrap, name);
  return tile;
}

// S3 買い物リスト画面: 「在庫切れ・要購入」のアイテムだけのチェックリスト
function groupByCategory(itemsToGroup) {
  const groups = new Map();
  for (const item of itemsToGroup) {
    if (!groups.has(item.category)) {
      groups.set(item.category, []);
    }
    groups.get(item.category).push(item);
  }
  return groups;
}

// チェックは「買い物かごに入れた」印にとどめ、実際の在庫反映は「買い物終了」ボタンでまとめて行う
const checkedForPurchase = new Set();

function toggleShoppingCheck(item) {
  if (checkedForPurchase.has(item.id)) {
    checkedForPurchase.delete(item.id);
  } else {
    checkedForPurchase.add(item.id);
  }
  renderShoppingList();
}

async function finishShopping() {
  if (checkedForPurchase.size === 0) return;

  const ids = [...checkedForPurchase];
  checkedForPurchase.clear();
  renderShoppingList();

  try {
    const batch = writeBatch(db);
    for (const id of ids) {
      batch.update(doc(db, "families", currentFamilyId, "items", id), {
        status: "in_stock",
        updatedAt: serverTimestamp(),
        updatedBy: currentUser.uid,
      });
    }
    await batch.commit();
  } catch (error) {
    console.error("買い物終了の反映に失敗しました", error);
    showSyncErrorSheet();
  }
}

function renderShoppingItemRow(item) {
  const isChecked = checkedForPurchase.has(item.id);

  const row = document.createElement("label");
  row.className = "shopping-item" + (isChecked ? " is-checked" : "");

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.className = "shopping-item__checkbox";
  checkbox.checked = isChecked;
  checkbox.addEventListener("change", () => toggleShoppingCheck(item));

  const icon = document.createElement("span");
  icon.className = "shopping-item__icon";
  setIconVisual(icon, item);
  applyCategoryTileColors(icon, item.category);

  const nameWrap = document.createElement("div");
  nameWrap.className = "shopping-item__name-wrap";

  const name = document.createElement("span");
  name.className = "shopping-item__name";
  name.textContent = item.name;
  nameWrap.appendChild(name);

  if (item.memo) {
    // メモの文の左にメモアイコンを付ける
    const memo = document.createElement("span");
    memo.className = "shopping-item__memo";
    const memoIcon = document.createElement("span");
    memoIcon.className = "shopping-item__memo-icon material-symbols-rounded";
    memoIcon.textContent = "sticky_note_2";
    const memoText = document.createElement("span");
    memoText.className = "shopping-item__memo-text";
    memoText.textContent = item.memo;
    memo.append(memoIcon, memoText);
    nameWrap.appendChild(memo);
  }

  row.append(checkbox, icon, nameWrap);
  return row;
}

function renderShoppingList() {
  const container = document.getElementById("shopping-list");
  container.innerHTML = "";

  const shoppingItems = items
    .filter((item) => item.status === "need_to_buy")
    .sort(compareItems);
  document.getElementById("shopping-count").textContent =
    shoppingItems.length > 0 ? `${shoppingItems.length}件` : "";

  const finishButton = document.getElementById("finish-shopping-btn");
  const finishBar = document.getElementById("finish-shopping-bar");

  if (shoppingItems.length === 0) {
    const empty = document.createElement("p");
    empty.className = "shopping-list__empty";
    empty.textContent = "買うものはありません";
    container.appendChild(empty);
    finishBar.hidden = true;
    return;
  }

  const groups = groupByCategory(shoppingItems);
  for (const [category, categoryItems] of groups) {
    const heading = document.createElement("h2");
    heading.className = "shopping-list__category";
    heading.textContent = category;
    container.appendChild(heading);

    for (const item of categoryItems) {
      container.appendChild(renderShoppingItemRow(item));
    }
  }

  finishBar.hidden = false;
  finishButton.disabled = checkedForPurchase.size === 0;
  // 「買い物終了」と「（○件を在庫ありにする）」をそれぞれ折り返さないまとまりにし、
  // 1行に収まらない幅のときだけ、この2つの間で改行されるようにする
  const mainLabel = document.createElement("span");
  mainLabel.className = "finish-shopping-btn__part";
  // チェックが0件のときは押せないので、次にすることを案内する文言(右にチェックマーク)にする
  if (checkedForPurchase.size > 0) {
    mainLabel.textContent = "買い物終了";
  } else {
    const checkMark = document.createElement("span");
    checkMark.className = "finish-shopping-btn__check material-symbols-rounded";
    checkMark.textContent = "check";
    mainLabel.append("買ったものにチェック", checkMark);
  }
  finishButton.replaceChildren(mainLabel);
  if (checkedForPurchase.size > 0) {
    const detailLabel = document.createElement("span");
    detailLabel.className = "finish-shopping-btn__part";
    detailLabel.textContent = `（${checkedForPurchase.size}件を在庫ありにする）`;
    finishButton.append(detailLabel);
  }
}

document.getElementById("finish-shopping-btn").addEventListener("click", finishShopping);

// 固定した買い物終了の帯の高さ(ボタンが2行になると高くなる)を、リスト下の余白に反映する。
// こうしておくと、一番下のアイテムまでスクロールしても帯の下に隠れない
new ResizeObserver(([entry]) => {
  const height = entry.target.offsetHeight;
  document.documentElement.style.setProperty("--finish-bar-height", `${height}px`);
}).observe(document.getElementById("finish-shopping-bar"));

// 画面遷移（下部ナビゲーション）
function showScreen(screenId) {
  for (const screen of document.querySelectorAll(".screen")) {
    screen.hidden = screen.id !== screenId;
  }
}

function navigateTo(screenId) {
  if (screenId !== "screen-home" && isEditMode) {
    setEditMode(false);
  }

  showScreen(screenId);
  document.querySelectorAll(".bottom-nav__item[data-screen]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.screen === screenId);
  });

  if (screenId === "screen-home") {
    renderItemList(getFilteredItems());
  } else if (screenId === "screen-shopping") {
    renderShoppingList();
  } else if (screenId === "screen-family") {
    renderFamilyScreen();
  }
}

document.querySelectorAll(".bottom-nav__item[data-screen]").forEach((btn) => {
  btn.addEventListener("click", () => navigateTo(btn.dataset.screen));
});

// メモ確認用モーダル

// アイテム保存時の入力チェック用モーダル(メモ確認モーダルと同じ形式)
function openValidationModal() {
  document.getElementById("validation-modal-overlay").hidden = false;
}

function closeValidationModal() {
  document.getElementById("validation-modal-overlay").hidden = true;
}

document.getElementById("validation-modal-close").addEventListener("click", closeValidationModal);
document.getElementById("validation-modal-overlay").addEventListener("click", (event) => {
  if (event.target.id === "validation-modal-overlay") closeValidationModal();
});

// アイテム削除確認用ボトムシート
document.getElementById("delete-confirm-sheet-confirm").addEventListener("click", confirmDeleteItem);
document.getElementById("delete-confirm-sheet-cancel").addEventListener("click", closeDeleteConfirmSheet);
document.getElementById("delete-confirm-sheet-overlay").addEventListener("click", (event) => {
  if (event.target.id === "delete-confirm-sheet-overlay") closeDeleteConfirmSheet();
});

// 通信エラー(Firestore/Storageへの保存失敗)のお知らせ用ボトムシート
function showSyncErrorSheet() {
  document.getElementById("storage-error-sheet-overlay").hidden = false;
}

function closeStorageErrorSheet() {
  document.getElementById("storage-error-sheet-overlay").hidden = true;
}

document.getElementById("storage-error-sheet-close").addEventListener("click", closeStorageErrorSheet);
document.getElementById("storage-error-sheet-overlay").addEventListener("click", (event) => {
  if (event.target.id === "storage-error-sheet-overlay") closeStorageErrorSheet();
});

// S4 アイテム登録・編集画面
let formState = null; // { id, name, reading, category, status, memo, iconUrl } / idがnullなら新規追加

function openItemForm(item) {
  formState = item
    ? {
        id: item.id,
        name: item.name,
        reading: item.reading || "",
        category: item.category,
        status: item.status,
        memo: item.memo || "",
        iconUrl: item.iconUrl || null,
      }
    : {
        id: null,
        name: "",
        reading: "",
        category: CATEGORIES[0].name,
        status: "in_stock",
        memo: "",
        iconUrl: null,
      };

  document.getElementById("item-form-title").textContent = item ? "アイテムを編集" : "アイテムを追加";
  document.getElementById("item-form-delete").hidden = !item;
  document.getElementById("item-form-name").value = formState.name;
  document.getElementById("item-form-reading").value = formState.reading;
  document.getElementById("item-form-memo").value = formState.memo;

  renderItemFormCategoryChips();
  renderItemFormStatusChips();
  updateItemFormIconPreview();

  showScreen("screen-item-form");
}

function closeItemForm() {
  formState = null;
  showScreen("screen-home");
}

function updateItemFormIconPreview() {
  const preview = document.getElementById("item-form-icon-preview-btn");
  preview.className =
    "item-tile__icon item-form__icon-preview" +
    (formState.status === "need_to_buy" ? " item-tile__icon--out-of-stock" : "");
  setIconVisual(preview, {
    iconUrl: formState.iconUrl,
    name: formState.name || "？",
  });
}

function renderItemFormCategoryChips() {
  const container = document.getElementById("item-form-category");
  container.innerHTML = "";

  for (const category of CATEGORIES) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className =
      "item-form__chip" +
      (category.name === formState.category ? " is-selected" : "");
    chip.textContent = category.name;
    chip.addEventListener("click", () => {
      formState.category = category.name;
      renderItemFormCategoryChips();
    });
    container.appendChild(chip);
  }
}

function renderItemFormStatusChips() {
  const container = document.getElementById("item-form-status");
  container.innerHTML = "";

  for (const option of STATUS_OPTIONS) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className =
      "item-form__chip" +
      (option.value === formState.status ? " is-selected" : "");
    chip.textContent = option.label;
    chip.addEventListener("click", () => {
      formState.status = option.value;
      renderItemFormStatusChips();
      updateItemFormIconPreview();
    });
    container.appendChild(chip);
  }
}

async function saveItemForm() {
  const name = formState.name.trim();
  if (!name && !formState.iconUrl) {
    openValidationModal();
    return;
  }

  try {
    // アイコンは圧縮済みのdata URL(またはnull)のまま、Firestoreのドキュメントに直接保存する
    const data = {
      name,
      reading: formState.reading.trim(),
      category: formState.category,
      status: formState.status,
      memo: formState.memo,
      iconUrl: formState.iconUrl || null,
      updatedAt: serverTimestamp(),
      updatedBy: currentUser.uid,
    };

    if (formState.id == null) {
      await addDoc(collection(db, "families", currentFamilyId, "items"), data);
    } else {
      await updateDoc(doc(db, "families", currentFamilyId, "items", formState.id), data);
    }

    closeItemForm();
    renderItemList(getFilteredItems());
  } catch (error) {
    console.error("アイテムの保存に失敗しました", error);
    showSyncErrorSheet();
  }
}

function deleteItemForm() {
  if (formState.id == null) return;
  document.getElementById("delete-confirm-sheet-overlay").hidden = false;
}

function closeDeleteConfirmSheet() {
  document.getElementById("delete-confirm-sheet-overlay").hidden = true;
}

async function confirmDeleteItem() {
  const itemId = formState.id;
  closeDeleteConfirmSheet();
  closeItemForm();

  try {
    await deleteDoc(doc(db, "families", currentFamilyId, "items", itemId));
    renderItemList(getFilteredItems());
  } catch (error) {
    console.error("アイテムの削除に失敗しました", error);
    showSyncErrorSheet();
  }
}

document.getElementById("add-item-btn").addEventListener("click", () => {
  if (isEditMode) setEditMode(false);
  openItemForm();
});
document.getElementById("edit-mode-btn").addEventListener("click", () => setEditMode(!isEditMode));
document.getElementById("item-form-cancel").addEventListener("click", closeItemForm);
document.getElementById("item-form-save").addEventListener("click", saveItemForm);
document.getElementById("item-form-delete").addEventListener("click", deleteItemForm);
document.getElementById("item-form-icon-preview-btn").addEventListener("click", openIconPicker);

document.getElementById("item-form-name").addEventListener("input", (event) => {
  formState.name = event.target.value;
  updateItemFormIconPreview();
});

document.getElementById("item-form-reading").addEventListener("input", (event) => {
  formState.reading = event.target.value;
});

document.getElementById("item-form-memo").addEventListener("input", (event) => {
  formState.memo = event.target.value;
});

// S5 アイコン選択画面
let iconPickerTempUrl = null;

function openIconPicker() {
  iconPickerTempUrl = formState.iconUrl;
  renderIconPickerPreview();
  showScreen("screen-icon-picker");
}

function closeIconPicker() {
  showScreen("screen-item-form");
}

function confirmIconPicker() {
  formState.iconUrl = iconPickerTempUrl;
  updateItemFormIconPreview();
  closeIconPicker();
}

function renderIconPickerPreview() {
  const preview = document.getElementById("icon-picker-preview");
  setIconVisual(preview, { iconUrl: iconPickerTempUrl, name: formState.name || "？" });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("画像の読み込みに失敗しました"));
    img.src = src;
  });
}

// 撮影直後の写真は数MBになることがあり、そのままではFirestoreのドキュメント
// サイズ上限(1MiB)をすぐに超えてしまうため、正方形・小サイズへ縮小してから
// JPEG圧縮し、data URLとしてFirestoreへ直接保存できるサイズに抑える。
const ICON_MAX_SIZE = 200;
const ICON_JPEG_QUALITY = 0.7;

async function resizeImageFileToDataUrl(file) {
  const originalDataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(originalDataUrl);

  const sourceSize = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - sourceSize) / 2;
  const sy = (img.naturalHeight - sourceSize) / 2;

  const canvas = document.createElement("canvas");
  canvas.width = ICON_MAX_SIZE;
  canvas.height = ICON_MAX_SIZE;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, sx, sy, sourceSize, sourceSize, 0, 0, ICON_MAX_SIZE, ICON_MAX_SIZE);

  return canvas.toDataURL("image/jpeg", ICON_JPEG_QUALITY);
}

async function handleIconFileSelected(event) {
  const file = event.target.files[0];
  event.target.value = ""; // 同じファイルを連続で選んだ時も change イベントが発火するように
  if (!file) return;

  const dataUrl = await resizeImageFileToDataUrl(file);
  iconPickerTempUrl = dataUrl;
  renderIconPickerPreview();
}

document.getElementById("icon-picker-cancel").addEventListener("click", closeIconPicker);
document.getElementById("icon-picker-confirm").addEventListener("click", confirmIconPicker);

document.getElementById("icon-picker-camera-btn").addEventListener("click", () => {
  document.getElementById("icon-picker-camera-input").click();
});
document.getElementById("icon-picker-file-btn").addEventListener("click", () => {
  document.getElementById("icon-picker-file-input").click();
});
document.getElementById("icon-picker-camera-input").addEventListener("change", handleIconFileSelected);
document.getElementById("icon-picker-file-input").addEventListener("change", handleIconFileSelected);

// S1 ログイン / 家族グループ選択画面、S7 家族・設定画面、認証・Firestore同期まわり
let currentUser = null;
let currentFamilyId = null;
let currentFamilyData = null;
let unsubscribeItems = null;
let unsubscribeFamilyDoc = null;

function detachFamilyRealtime() {
  if (unsubscribeItems) {
    unsubscribeItems();
    unsubscribeItems = null;
  }
  if (unsubscribeFamilyDoc) {
    unsubscribeFamilyDoc();
    unsubscribeFamilyDoc = null;
  }
  currentFamilyId = null;
  currentFamilyData = null;
  items = [];
  checkedForPurchase.clear();
}

function attachFamilyRealtime(familyId) {
  currentFamilyId = familyId;

  unsubscribeItems = onSnapshot(
    collection(db, "families", familyId, "items"),
    (snapshot) => {
      items = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderCategoryTabs();
      renderItemList(getFilteredItems());
      if (!document.getElementById("screen-shopping").hidden) {
        renderShoppingList();
      }
    },
    (error) => {
      console.error("アイテムの同期に失敗しました", error);
      showSyncErrorSheet();
    }
  );

  unsubscribeFamilyDoc = onSnapshot(doc(db, "families", familyId), (snap) => {
    currentFamilyData = snap.data() || null;
    if (!document.getElementById("screen-family").hidden) {
      renderFamilyScreen();
    }
  });
}

// 紛らわしい文字(0/O/1/I/l)を除いた、推測されにくい招待コード用の文字セット
const INVITE_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateInviteCode(length = 10) {
  const values = new Uint32Array(length);
  crypto.getRandomValues(values);
  return Array.from(values, (v) => INVITE_CODE_CHARS[v % INVITE_CODE_CHARS.length]).join("");
}

// 個人利用版からの引き継ぎ: 家族グループを新規作成した直後にだけ、
// 端末に残っている旧データ(localStorage)を一度だけFirestoreへ取り込む。
async function migrateLegacyItemsIfAny(familyId) {
  const legacyItems = readLegacyLocalItems();
  if (legacyItems.length === 0) return;

  const batch = writeBatch(db);
  for (const legacyItem of legacyItems) {
    const itemRef = doc(collection(db, "families", familyId, "items"));
    batch.set(itemRef, {
      name: legacyItem.name || "",
      reading: "",
      category: legacyItem.category || CATEGORIES[0].name,
      status: legacyItem.status === "need_to_buy" ? "need_to_buy" : "in_stock",
      memo: legacyItem.memo || "",
      iconUrl: legacyItem.iconUrl || null,
      updatedAt: serverTimestamp(),
      updatedBy: currentUser.uid,
    });
  }
  await batch.commit();
}

async function createFamily(name) {
  const familyRef = doc(collection(db, "families"));
  const inviteCode = generateInviteCode();

  await setDoc(familyRef, {
    name,
    inviteCode,
    memberUids: [currentUser.uid],
    members: {
      [currentUser.uid]: {
        displayName: currentUser.displayName || "",
        photoURL: currentUser.photoURL || "",
        joinedAt: serverTimestamp(),
      },
    },
  });
  await setDoc(doc(db, "inviteCodes", inviteCode), { familyId: familyRef.id });

  attachFamilyRealtime(familyRef.id);
  await migrateLegacyItemsIfAny(familyRef.id);
  navigateTo("screen-home");
}

async function joinFamilyByCode(code) {
  const normalizedCode = code.trim().toUpperCase();
  const codeSnap = await getDoc(doc(db, "inviteCodes", normalizedCode));
  if (!codeSnap.exists()) {
    throw new Error("招待コードが見つかりませんでした");
  }
  const { familyId } = codeSnap.data();

  await updateDoc(doc(db, "families", familyId), {
    memberUids: arrayUnion(currentUser.uid),
    [`members.${currentUser.uid}`]: {
      displayName: currentUser.displayName || "",
      photoURL: currentUser.photoURL || "",
      joinedAt: serverTimestamp(),
    },
  });

  attachFamilyRealtime(familyId);
  navigateTo("screen-home");
}

async function findMyFamilyId() {
  const q = query(
    collection(db, "families"),
    where("memberUids", "array-contains", currentUser.uid),
    limit(1)
  );
  const snap = await getDocs(q);
  return snap.empty ? null : snap.docs[0].id;
}

function renderFamilyScreen() {
  if (!currentFamilyData) return;
  document.getElementById("family-info-name").textContent = currentFamilyData.name;
  document.getElementById("family-info-code").textContent = currentFamilyData.inviteCode;

  const list = document.getElementById("family-info-members");
  list.innerHTML = "";
  const membersMap = currentFamilyData.members || {};
  for (const uid of currentFamilyData.memberUids || []) {
    const member = membersMap[uid];
    const li = document.createElement("li");
    li.className = "family-screen__member family-screen__card";
    li.textContent = (member && member.displayName) || "(名前未設定)";
    list.appendChild(li);
  }
}

function showLoginView(view) {
  document.getElementById("login-signin-view").hidden = view !== "signin";
  document.getElementById("login-family-view").hidden = view !== "family";
  document.getElementById("login-loading").hidden = view !== "loading";
}

function showLoginFamilyError(message) {
  const el = document.getElementById("login-family-error");
  el.textContent = message;
  el.hidden = false;
}

function hideLoginFamilyError() {
  document.getElementById("login-family-error").hidden = true;
}

document.getElementById("login-google-btn").addEventListener("click", () => {
  signInWithRedirect(auth, googleProvider);
});

document.getElementById("family-create-btn").addEventListener("click", async () => {
  const name = document.getElementById("family-create-name").value.trim();
  if (!name) {
    showLoginFamilyError("グループ名を入力してください");
    return;
  }
  hideLoginFamilyError();
  showLoginView("loading");
  try {
    await createFamily(name);
  } catch (error) {
    console.error("グループの作成に失敗しました", error);
    showLoginView("family");
    showLoginFamilyError("グループの作成に失敗しました。もう一度お試しください。");
  }
});

document.getElementById("family-join-btn").addEventListener("click", async () => {
  const code = document.getElementById("family-join-code").value.trim();
  if (!code) {
    showLoginFamilyError("招待コードを入力してください");
    return;
  }
  hideLoginFamilyError();
  showLoginView("loading");
  try {
    await joinFamilyByCode(code);
  } catch (error) {
    console.error("グループへの参加に失敗しました", error);
    showLoginView("family");
    showLoginFamilyError("招待コードが正しいかご確認の上、もう一度お試しください。");
  }
});

// 招待コードだけをクリップボードにコピーする。
// Clipboard APIが使えない環境向けに、一時的なtextareaを使う旧方式も試す。
async function copyTextToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  textarea.remove();
  if (!ok) throw new Error("コピーに失敗しました");
}

let copyFeedbackTimer = null;

// コピー結果をボタン上に2秒間表示してから元に戻す
function showCopyFeedback(succeeded) {
  const icon = document.getElementById("family-code-copy-icon");
  const label = document.getElementById("family-code-copy-label");
  icon.textContent = succeeded ? "check" : "error";
  // 狭い画面でも招待コードが折り返さないよう、ボタンの文字は「コピー」以下の長さにする
  label.textContent = succeeded ? "完了" : "失敗";
  clearTimeout(copyFeedbackTimer);
  copyFeedbackTimer = setTimeout(() => {
    icon.textContent = "content_copy";
    label.textContent = "コピー";
  }, 2000);
}

document.getElementById("family-code-copy-btn").addEventListener("click", async () => {
  const code = currentFamilyData && currentFamilyData.inviteCode;
  if (!code) return;
  try {
    await copyTextToClipboard(code);
    showCopyFeedback(true);
  } catch (error) {
    console.error("招待コードのコピーに失敗しました", error);
    showCopyFeedback(false);
  }
});

document.getElementById("family-logout-btn").addEventListener("click", async () => {
  await signOut(auth);
});

async function initApp() {
  try {
    await getRedirectResult(auth);
  } catch (error) {
    console.error("ログインに失敗しました", error);
  }

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      currentUser = null;
      detachFamilyRealtime();
      showScreen("screen-login");
      showLoginView("signin");
      return;
    }

    currentUser = user;
    showScreen("screen-login");
    showLoginView("loading");

    try {
      const familyId = await findMyFamilyId();
      if (familyId) {
        attachFamilyRealtime(familyId);
        navigateTo("screen-home");
      } else {
        showLoginView("family");
      }
    } catch (error) {
      console.error("家族グループの確認に失敗しました", error);
      showLoginView("signin");
    }
  });
}

initApp();
