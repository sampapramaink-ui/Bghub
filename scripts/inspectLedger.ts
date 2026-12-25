import { initializeApp } from 'firebase/app';
import { initializeFirestore, getDocs, collection, memoryLocalCache, doc, getDoc } from 'firebase/firestore';
import * as fs from 'fs';

const config = JSON.parse(fs.readFileSync('./firebase-applet-config.json', 'utf8'));
const app = initializeApp(config);
const db = initializeFirestore(app, {
  localCache: memoryLocalCache(),
  experimentalAutoDetectLongPolling: true,
}, config.firestoreDatabaseId);

async function inspectLedger() {
  console.log('=== DETAILED USER DOCS ===');
  const snap = await getDocs(collection(db, 'users'));
  for (const d of snap.docs) {
    console.log(`User [${d.id}]:`, JSON.stringify(d.data(), null, 2));
  }

  console.log('\n=== RECENT TRANSACTIONS FOR TNASKAR5500 ===');
  const txSnap = await getDocs(collection(db, 'transactions'));
  const userTxs = txSnap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter((t: any) => t.userId === 'O6VBNfenBaeNSWAy47SO0ewhFd22' || t.userEmail === 'tnaskar5500@gmail.com');
  console.log(`Found ${userTxs.length} transactions for tnaskar5500.`);
  // print last 10 transactions
  console.log('Sample transactions:', userTxs.slice(-10));
}

inspectLedger().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
