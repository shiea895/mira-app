// 家族共有版(Firebase連携)のE2Eテスト。
// 実行前提: `npm run emulators` でAuth/Firestore/Storage/Hostingエミュレータが起動していること。
// 実行方法: npm run test:e2e
const { chromium } = require("playwright");
const path = require("path");

const BASE_URL = "http://127.0.0.1:5000/";
let pass = 0;
let fail = 0;

function ok(label, condition, detail) {
  if (condition) {
    pass++;
    console.log(`OK   ${label}`);
  } else {
    fail++;
    console.log(`FAIL ${label}${detail ? ` -- ${detail}` : ""}`);
  }
}

// Authエミュレータの「サインイン」擬似IDP画面を操作し、新しいテストアカウントでログインする
async function signInWithFakeGoogle(page, email, displayName) {
  await page.click("#login-google-btn");
  await page.waitForURL(/127\.0\.0\.1:9099\/emulator\/auth\/handler/, { timeout: 10000 });
  await page.click("#add-account-button");
  await page.fill("#email-input", email);
  await page.fill("#display-name-input", displayName);
  await page.click("#sign-in");
  await page.waitForURL(BASE_URL, { timeout: 10000 });
  await page.waitForSelector("#login-family-view:not([hidden]), #screen-home:not([hidden])", {
    timeout: 10000,
  });
}

async function resetEmulators() {
  await fetch("http://127.0.0.1:8080/emulator/v1/projects/demo-mira-app/databases/(default)/documents", {
    method: "DELETE",
  });
  await fetch("http://127.0.0.1:9099/emulator/v1/projects/demo-mira-app/accounts", {
    method: "DELETE",
  });
}

async function main() {
  await resetEmulators();

  const browser = await chromium.launch();
  const errors = [];

  // === 1. ログイン〜家族グループ新規作成〜アイテム追加(アイコンアップロード込み) ===
  const ctxA = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageA = await ctxA.newPage();
  pageA.on("pageerror", (e) => errors.push(`[A] ${String(e)}`));
  pageA.on("console", (m) => {
    if (m.type() === "error") errors.push(`[A console] ${m.text()}`);
  });

  await pageA.goto(BASE_URL);
  ok("起動直後はログイン画面(S1)が表示される", await pageA.$eval("#screen-login", (el) => !el.hidden));

  await signInWithFakeGoogle(pageA, "alice@test.local", "アリス");
  ok(
    "ログイン後、familyが無ければグループ作成/参加カードが表示される",
    await pageA.$eval("#login-family-view", (el) => !el.hidden)
  );

  await pageA.fill("#family-create-name", "テスト家族");
  await pageA.click("#family-create-btn");
  await pageA.waitForSelector("#screen-home:not([hidden])", { timeout: 10000 });
  ok("グループ作成後、ホーム画面(S2)に遷移する", true);

  // アイテムを1件、アイコン画像つきで追加
  await pageA.click("#add-item-btn");
  await pageA.waitForSelector("#screen-item-form:not([hidden])");
  await pageA.fill("#item-form-name", "テストアイテム1");
  await pageA.click("#item-form-icon-preview-btn");
  await pageA.waitForSelector("#screen-icon-picker:not([hidden])");
  await pageA.setInputFiles("#icon-picker-file-input", path.join(__dirname, "fixtures", "test-icon.jpg"));
  await pageA.waitForFunction(() => {
    const preview = document.getElementById("icon-picker-preview");
    return preview && preview.querySelector("img");
  });
  await pageA.click("#icon-picker-confirm");
  await pageA.waitForSelector("#screen-item-form:not([hidden])");
  await pageA.click("#item-form-save");
  await pageA.waitForSelector("#screen-home:not([hidden])");

  await pageA.waitForFunction(() => {
    return [...document.querySelectorAll(".item-tile__name-text")].some((el) => el.textContent === "テストアイテム1");
  }, { timeout: 10000 });
  ok("追加したアイテムがホーム画面に表示される", true);

  const uploadedIconIsHttpUrl = await pageA.evaluate(() => {
    const tile = [...document.querySelectorAll(".item-tile")].find((t) =>
      t.querySelector(".item-tile__name-text").textContent === "テストアイテム1"
    );
    const img = tile.querySelector(".item-tile__icon img");
    return img ? img.src.startsWith("http://127.0.0.1:9199/") : false;
  });
  ok("アイコン画像がFirebase Storage(エミュレータ)のURLとして表示される", uploadedIconIsHttpUrl);

  // 招待コードをS7(家族・設定画面)から取得
  await pageA.click('#screen-home .bottom-nav__item[data-screen="screen-family"]');
  await pageA.waitForSelector("#screen-family:not([hidden])");
  await pageA.waitForFunction(() => document.getElementById("family-info-code").textContent.length > 0);
  const inviteCode = await pageA.$eval("#family-info-code", (el) => el.textContent.trim());
  ok("S7画面に招待コードが表示される", /^[A-Z0-9]{10}$/.test(inviteCode), inviteCode);
  const memberCountAfterA = await pageA.$$eval(".family-screen__member", (els) => els.length);
  ok("S7画面にメンバー1名(アリス)が表示される", memberCountAfterA === 1, `count=${memberCountAfterA}`);

  // === 2. 別アカウント(別ブラウザコンテキスト)が招待コードで参加し、リアルタイム同期を確認 ===
  const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await ctxB.newPage();
  pageB.on("pageerror", (e) => errors.push(`[B] ${String(e)}`));
  pageB.on("console", (m) => {
    if (m.type() === "error") errors.push(`[B console] ${m.text()}`);
  });

  await pageB.goto(BASE_URL);
  await signInWithFakeGoogle(pageB, "bob@test.local", "ボブ");
  await pageB.waitForSelector("#login-family-view:not([hidden])");
  await pageB.fill("#family-join-code", inviteCode);
  await pageB.click("#family-join-btn");
  await pageB.waitForSelector("#screen-home:not([hidden])", { timeout: 10000 });

  await pageB.waitForFunction(() => {
    return [...document.querySelectorAll(".item-tile__name-text")].some((el) => el.textContent === "テストアイテム1");
  }, { timeout: 10000 });
  ok("招待コードで参加した別アカウントにも既存アイテムが見える", true);

  // ボブが新しいアイテムを追加 -> アリス側に自動反映されるか(リアルタイム同期の核心)
  await pageB.click("#add-item-btn");
  await pageB.waitForSelector("#screen-item-form:not([hidden])");
  await pageB.fill("#item-form-name", "テストアイテム2(ボブ追加)");
  await pageB.click("#item-form-save");
  await pageB.waitForSelector("#screen-home:not([hidden])");

  await pageA.click('#screen-family .bottom-nav__item[data-screen="screen-home"]');
  await pageA.waitForFunction(() => {
    return [...document.querySelectorAll(".item-tile__name-text")].some(
      (el) => el.textContent === "テストアイテム2(ボブ追加)"
    );
  }, { timeout: 10000 });
  ok("ボブが追加したアイテムが、リロード無しでアリス側にリアルタイム反映される", true);

  // アリスが在庫状態を切替 -> ボブ側に自動反映されるか
  await pageA.click(
    '.item-tile:has(.item-tile__name-text:text("テストアイテム2(ボブ追加)")) .item-tile__icon-wrap'
  );
  await pageA.waitForFunction(() => {
    const tile = [...document.querySelectorAll(".item-tile")].find(
      (t) => t.querySelector(".item-tile__name-text").textContent === "テストアイテム2(ボブ追加)"
    );
    return tile && tile.querySelector(".item-tile__icon--out-of-stock");
  });

  await pageB.waitForFunction(() => {
    const tile = [...document.querySelectorAll(".item-tile")].find(
      (t) => t.querySelector(".item-tile__name-text").textContent === "テストアイテム2(ボブ追加)"
    );
    return tile && tile.querySelector(".item-tile__icon--out-of-stock");
  }, { timeout: 10000 });
  ok("アリスの在庫切替が、ボブ側にリアルタイム反映される", true);

  // ボブ側がS7を見ると、アリス・ボブ2名のメンバーが見える
  await pageB.click('#screen-home .bottom-nav__item[data-screen="screen-family"]');
  await pageB.waitForSelector("#screen-family:not([hidden])");
  await pageB.waitForFunction(() => document.querySelectorAll(".family-screen__member").length === 2);
  ok("S7画面にメンバー2名(アリス・ボブ)が表示される", true);

  // ボブが削除 -> アリス側からも消えるか
  await pageB.click('#screen-family .bottom-nav__item[data-screen="screen-home"]');
  await pageB.click(
    '.item-tile:has(.item-tile__name-text:text("テストアイテム2(ボブ追加)")) .item-tile__name'
  );
  // メモが無いのでメモモーダルは開かない(通常タップは何も起きない)。削除は編集モード経由で行う。
  await pageB.click("#edit-mode-btn");
  await pageB.click(
    '.item-tile:has(.item-tile__name-text:text("テストアイテム2(ボブ追加)")) .item-tile__icon-wrap'
  );
  await pageB.waitForSelector("#screen-item-form:not([hidden])");
  await pageB.click("#item-form-delete");
  await pageB.click("#delete-confirm-sheet-confirm");
  await pageB.waitForSelector("#screen-home:not([hidden])");

  await pageA.waitForFunction(() => {
    return ![...document.querySelectorAll(".item-tile__name-text")].some(
      (el) => el.textContent === "テストアイテム2(ボブ追加)"
    );
  }, { timeout: 10000 });
  ok("ボブが削除したアイテムが、アリス側からもリアルタイムで消える", true);

  // === 3. ログアウトでログイン画面に戻る ===
  await pageB.click('#screen-home .bottom-nav__item[data-screen="screen-family"]');
  await pageB.click("#family-logout-btn");
  await pageB.waitForSelector("#screen-login:not([hidden])", { timeout: 10000 });
  ok("ログアウトするとログイン画面(S1)に戻る", true);

  // === 4. 個人利用版からのデータ移行(旧localStorageデータの引き継ぎ) ===
  const ctxC = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageC = await ctxC.newPage();
  pageC.on("pageerror", (e) => errors.push(`[C] ${String(e)}`));

  await pageC.goto(BASE_URL);
  await pageC.evaluate(() => {
    localStorage.setItem(
      "mira-app:items",
      JSON.stringify([
        { id: "legacy-1", name: "旧データ牛乳", category: "食品", status: "need_to_buy", memo: "" },
      ])
    );
  });
  await pageC.reload();
  await signInWithFakeGoogle(pageC, "carol@test.local", "キャロル");
  await pageC.waitForSelector("#login-family-view:not([hidden])");
  await pageC.fill("#family-create-name", "キャロル家");
  await pageC.click("#family-create-btn");
  await pageC.waitForSelector("#screen-home:not([hidden])", { timeout: 10000 });

  await pageC.waitForFunction(() => {
    return [...document.querySelectorAll(".item-tile__name-text")].some((el) => el.textContent === "旧データ牛乳");
  }, { timeout: 10000 });
  ok("個人利用版のlocalStorageデータが、グループ作成時にFirestoreへ移行される", true);

  // === 5. 画面幅ごとの横はみ出しチェック(S1ログイン画面、S7家族画面) ===
  for (const width of [320, 390, 428]) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(BASE_URL);
    await page.waitForSelector("#screen-login:not([hidden])");
    const overflowLogin = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    ok(`[${width}px] ログイン画面(S1)で横はみ出しが無い`, !overflowLogin);
    await ctx.close();
  }

  ok("JSコンソールエラー・ページエラーが発生していない", errors.length === 0, JSON.stringify(errors));

  await browser.close();

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
