// Firestoreセキュリティルール(firestore.rules)の自動テスト。
// 「正規メンバーは読み書きできる」だけでなく「権限のないアクセスは拒否される」ことを検証する。
// 実行前提: `npm run emulators` でFirestoreエミュレータ(127.0.0.1:8080)が起動していること。
// 実行方法: npm run test:rules

const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require("@firebase/rules-unit-testing");
const fs = require("fs");
const path = require("path");

const PROJECT_ID = "demo-mira-app";

let pass = 0;
let fail = 0;

async function check(label, promise) {
  try {
    await promise;
    pass++;
    console.log(`OK   ${label}`);
  } catch (error) {
    fail++;
    console.log(`FAIL ${label}`);
    console.log(`     ${error.message}`);
  }
}

async function main() {
  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync(path.join(__dirname, "..", "firestore.rules"), "utf8"),
      host: "127.0.0.1",
      port: 8080,
    },
    storage: {
      rules: fs.readFileSync(path.join(__dirname, "..", "storage.rules"), "utf8"),
      host: "127.0.0.1",
      port: 9199,
    },
  });

  await testEnv.clearFirestore();

  const OWNER_UID = "owner-uid";
  const MEMBER_UID = "member-uid";
  const OUTSIDER_UID = "outsider-uid";
  const FAMILY_ID = "family-1";
  const INVITE_CODE = "TESTCODE1";

  // ルールを経由せず、テスト用のデータを直接投入する
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.collection("families").doc(FAMILY_ID).set({
      name: "テスト家族",
      inviteCode: INVITE_CODE,
      memberUids: [OWNER_UID, MEMBER_UID],
      members: {
        [OWNER_UID]: { displayName: "オーナー" },
        [MEMBER_UID]: { displayName: "メンバー" },
      },
    });
    await db.collection("families").doc(FAMILY_ID).collection("items").doc("item-1").set({
      name: "牛乳",
      category: "食品",
      status: "in_stock",
      memo: "",
      iconUrl: null,
    });
    await db.collection("inviteCodes").doc(INVITE_CODE).set({ familyId: FAMILY_ID });
  });

  const ownerDb = testEnv.authenticatedContext(OWNER_UID).firestore();
  const memberDb = testEnv.authenticatedContext(MEMBER_UID).firestore();
  const outsiderDb = testEnv.authenticatedContext(OUTSIDER_UID).firestore();
  const anonDb = testEnv.unauthenticatedContext().firestore();

  // --- families ドキュメント ---
  await check(
    "メンバーはfamilyドキュメントを読める",
    assertSucceeds(ownerDb.collection("families").doc(FAMILY_ID).get())
  );
  await check(
    "非メンバーはfamilyドキュメントを読めない",
    assertFails(outsiderDb.collection("families").doc(FAMILY_ID).get())
  );
  await check(
    "未ログインはfamilyドキュメントを読めない",
    assertFails(anonDb.collection("families").doc(FAMILY_ID).get())
  );

  // --- families/{id}/items サブコレクション ---
  await check(
    "メンバーはアイテムを読める",
    assertSucceeds(memberDb.collection("families").doc(FAMILY_ID).collection("items").doc("item-1").get())
  );
  await check(
    "非メンバーはアイテムを読めない",
    assertFails(outsiderDb.collection("families").doc(FAMILY_ID).collection("items").doc("item-1").get())
  );
  await check(
    "メンバーはアイテムを追加できる",
    assertSucceeds(
      ownerDb.collection("families").doc(FAMILY_ID).collection("items").add({
        name: "卵",
        category: "食品",
        status: "in_stock",
        memo: "",
        iconUrl: null,
      })
    )
  );
  await check(
    "非メンバーはアイテムを追加できない",
    assertFails(
      outsiderDb.collection("families").doc(FAMILY_ID).collection("items").add({
        name: "不正侵入",
        category: "食品",
        status: "in_stock",
        memo: "",
        iconUrl: null,
      })
    )
  );
  await check(
    "非メンバーはアイテムを削除できない",
    assertFails(outsiderDb.collection("families").doc(FAMILY_ID).collection("items").doc("item-1").delete())
  );

  // --- family作成 ---
  await check(
    "自分1人だけをmemberUidsに持つfamilyは作成できる",
    assertSucceeds(
      testEnv.authenticatedContext("new-owner").firestore().collection("families").doc("new-family").set({
        name: "新しい家族",
        inviteCode: "NEWCODE001",
        memberUids: ["new-owner"],
        members: { "new-owner": { displayName: "新オーナー" } },
      })
    )
  );
  await check(
    "他人を混ぜたmemberUidsでのfamily作成は拒否される",
    assertFails(
      testEnv.authenticatedContext("sneaky").firestore().collection("families").doc("sneaky-family").set({
        name: "なりすまし",
        inviteCode: "SNEAKY0001",
        memberUids: ["sneaky", "victim-uid"],
        members: {},
      })
    )
  );

  // --- 招待コードによる参加(family更新) ---
  await check(
    "招待コードを知っている非メンバーは自分自身をmemberUidsに追加して参加できる",
    assertSucceeds(
      outsiderDb
        .collection("families")
        .doc(FAMILY_ID)
        .update({
          memberUids: [OWNER_UID, MEMBER_UID, OUTSIDER_UID],
          [`members.${OUTSIDER_UID}`]: { displayName: "新規参加者" },
        })
    )
  );
  await check(
    "参加と同時にfamily名を書き換えることはできない",
    assertFails(
      testEnv
        .authenticatedContext("sneaky2")
        .firestore()
        .collection("families")
        .doc(FAMILY_ID)
        .update({
          name: "乗っ取り家族",
          memberUids: [OWNER_UID, MEMBER_UID, "sneaky2"],
        })
    )
  );
  // ここまでの流れでOUTSIDER_UIDは正規メンバーになっているため、以降の
  // 「非メンバーならでは」のテストは、まだ一度も関わっていない別のuid/familyを使う
  const TRUE_OUTSIDER_UID = "true-outsider-uid";
  const trueOutsiderDb = testEnv.authenticatedContext(TRUE_OUTSIDER_UID).firestore();

  await check(
    "非メンバーはmemberUidsへ第三者を勝手に追加することはできない",
    assertFails(
      trueOutsiderDb
        .collection("families")
        .doc(FAMILY_ID)
        .update({ memberUids: [OWNER_UID, MEMBER_UID, OUTSIDER_UID, "ghost-uid"] })
    )
  );
  await check(
    "既存メンバーも自分以外(第三者)をmemberUidsへ直接追加することはできない",
    assertFails(
      ownerDb
        .collection("families")
        .doc(FAMILY_ID)
        .update({ memberUids: [OWNER_UID, MEMBER_UID, OUTSIDER_UID, "ghost-uid"] })
    )
  );

  // --- inviteCodes ---
  await check(
    "ログイン済みなら誰でも招待コードを引ける(familyIdの解決)",
    assertSucceeds(trueOutsiderDb.collection("inviteCodes").doc(INVITE_CODE).get())
  );
  await check(
    "未ログインは招待コードを引けない",
    assertFails(anonDb.collection("inviteCodes").doc(INVITE_CODE).get())
  );
  await check(
    "familyの非メンバーは新しい招待コードを作成できない",
    assertFails(trueOutsiderDb.collection("inviteCodes").doc("HACKEDCODE").set({ familyId: FAMILY_ID }))
  );
  await check(
    "familyのメンバーは招待コードを作成できる",
    assertSucceeds(ownerDb.collection("inviteCodes").doc("OWNERCODE1").set({ familyId: FAMILY_ID }))
  );

  // --- Storage: families/{familyId}/icons/{file} ---
  const iconPath = `families/${FAMILY_ID}/icons/test-icon.jpg`;
  const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]); // 中身は最小限のダミーJPEGバイト列で十分

  await check(
    "メンバーはそのfamilyのアイコン画像をアップロードできる",
    assertSucceeds(
      testEnv.authenticatedContext(MEMBER_UID).storage().ref(iconPath).put(tinyJpeg, { contentType: "image/jpeg" })
    )
  );
  await check(
    "非メンバーはそのfamilyのアイコン画像をアップロードできない",
    assertFails(
      testEnv
        .authenticatedContext(TRUE_OUTSIDER_UID)
        .storage()
        .ref(iconPath)
        .put(tinyJpeg, { contentType: "image/jpeg" })
    )
  );
  await check(
    "未ログインはアイコン画像をアップロードできない",
    assertFails(
      testEnv.unauthenticatedContext().storage().ref(iconPath).put(tinyJpeg, { contentType: "image/jpeg" })
    )
  );

  await testEnv.cleanup();

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
