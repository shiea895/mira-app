// Firebaseコンソールで発行される、Webアプリ向けの設定値。
// これはAPIキーを含んでいても「秘密情報」ではなく、クライアント側コードに書く前提のもの。
// 実際のアクセス制御は firestore.rules のセキュリティルールで行う。
//
// 無料のSparkプランで運用している(Firebase Storageは使わない。アイコンはFirestoreに保存)。

// 本番(Firebase Hosting: https://mira-app-51df4.web.app)用の設定値
const productionConfig = {
  apiKey: "AIzaSyCNIsNNkw-MNvswCL4gbxOP9I8bFKh5wNM",
  // アプリ本体と同じドメイン(web.app)にする。firebaseapp.comのままだと、
  // Safari等の「別ドメインのデータ遮断」でsignInWithRedirectの結果が受け取れず、
  // ログイン後にログイン画面へ戻されてしまう。
  // (Google Cloudコンソールで https://mira-app-51df4.web.app/__/auth/handler を
  //  OAuthクライアントの「承認済みのリダイレクトURI」に追加済みであること)
  authDomain: "mira-app-51df4.web.app",
  projectId: "mira-app-51df4",
  storageBucket: "mira-app-51df4.firebasestorage.app",
  messagingSenderId: "329119283315",
  appId: "1:329119283315:web:b5c33e9b0230227650d206",
};

// ローカル開発(npm run emulators)・自動テスト用の設定値。
// 「demo-」で始まるプロジェクトIDはエミュレータ専用扱いになり、本番のデータには一切触れない。
// エミュレータでは projectId 以外の値は使われないため、ダミー値のままでよい。
const emulatorConfig = {
  apiKey: "demo-api-key",
  authDomain: "demo-mira-app.firebaseapp.com",
  projectId: "demo-mira-app",
  storageBucket: "demo-mira-app.appspot.com",
  messagingSenderId: "000000000000",
  appId: "1:000000000000:web:0000000000000000000000",
};

// firebase-init.js と同じ判定で、localhostの時だけエミュレータ用の値を使う
const isLocalDev = location.hostname === "localhost" || location.hostname === "127.0.0.1";

export const firebaseConfig = isLocalDev ? emulatorConfig : productionConfig;
