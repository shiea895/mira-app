// Firebaseコンソールで発行される、Webアプリ向けの設定値。
// これはAPIキーを含んでいても「秘密情報」ではなく、クライアント側コードに書く前提のもの。
// 実際のアクセス制御は firestore.rules / storage.rules 側のセキュリティルールで行う。
//
// ローカル開発(npm run emulators)では projectId 以外の値は使われないため、
// このままのダミー値でエミュレータに接続できる。
// 本番公開時は、Firebaseコンソールで作成した実際のプロジェクトの値に置き換える。
export const firebaseConfig = {
  apiKey: "demo-api-key",
  authDomain: "demo-mira-app.firebaseapp.com",
  projectId: "demo-mira-app",
  storageBucket: "demo-mira-app.appspot.com",
  messagingSenderId: "000000000000",
  appId: "1:000000000000:web:0000000000000000000000",
};
