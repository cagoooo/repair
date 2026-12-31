// @vitest-environment node
// 行政系統（cagoooo/staff）Firestore 規則回歸；人名與信箱皆為虛構。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import {
  addDoc, arrayUnion, collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

const SCHOOL = '@mail2.smes.tyc.edu.tw';
let testEnv;
const google = (uid, email, extra = {}) => testEnv.authenticatedContext(uid, {
  email, email_verified: true, firebase: { sign_in_provider: 'google.com' }, ...extra
}).firestore();
const data = (db, ...path) => doc(db, 'artifacts', 'default-app-id', 'public', 'data', ...path);
const list = (db, ...path) => collection(db, 'artifacts', 'default-app-id', 'public', 'data', ...path);

const teacher = () => google('teacher', `teacher${SCHOOL}`);
const other = () => google('other', `other${SCHOOL}`);
const admin = () => google('admin', `admin${SCHOOL}`);
const legacyGmail = () => google('legacy', 'legacy@example.com');
const outsider = () => google('outsider', 'outsider@example.com');
const disabled = () => google('disabled', `disabled${SCHOOL}`);
const anonymous = () => testEnv.authenticatedContext('anon', {
  firebase: { sign_in_provider: 'anonymous' }
}).firestore();

const newUser = (uid, email) => ({
  googleUid: uid, email, name: '測試者', jobTitle: '待設定', username: email,
  photoURL: '', createdAt: '2026-12-31T00:00:00.000Z', authType: 'google'
});
const event = authorId => ({
  authorId, authorName: '測試者', title: '測試行程', date: '2026-12-31', targets: [],
  completedBy: [], readBy: [], pinned: false, createdAt: '2026-12-31T00:00:00.000Z'
});

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-repair',
    firestore: { rules: readFileSync(resolve('firestore.rules'), 'utf8') }
  });
});
beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(data(db, 'users', 'teacher'), newUser('teacher', `teacher${SCHOOL}`)),
      setDoc(data(db, 'users', 'other'), { ...newUser('other', `other${SCHOOL}`), role: 'user' }),
      setDoc(data(db, 'users', 'admin'), { ...newUser('admin', `admin${SCHOOL}`), role: 'admin' }),
      setDoc(data(db, 'users', 'legacy'), newUser('legacy', 'legacy@example.com')),
      setDoc(data(db, 'users', 'disabled'), { ...newUser('disabled', `disabled${SCHOOL}`), disabled: true }),
      setDoc(data(db, 'users', 'anon'), { username: 'old', name: '舊帳號', password: 'x' }),
      setDoc(data(db, 'school_events', 'e1'), event('teacher')),
      setDoc(data(db, 'school_events', 'e1', 'comments', 'c1'), { authorId: 'teacher', content: '測試' }),
      setDoc(data(db, 'reminders', 'r1'), { userId: 'teacher', eventId: 'e1' }),
      setDoc(data(db, 'tags', 't1'), { name: '會議', createdBy: 'teacher' }),
      setDoc(data(db, 'event_templates', 'p1'), { createdBy: 'teacher', name: '範本' }),
      setDoc(doc(db, 'line_followers', 'f1'), { isBound: false })
    ]);
  });
});
afterAll(async () => { await testEnv?.cleanup(); });

describe('行政系統 users', () => {
  it('不能把自己改成管理員，也不能改停用、信箱等欄位', async () => {
    for (const change of [{ role: 'admin' }, { disabled: true }, { email: `admin${SCHOOL}` }, { googleUid: 'admin' }]) {
      await assertFails(updateDoc(data(teacher(), 'users', 'teacher'), change));
    }
    await assertFails(setDoc(data(teacher(), 'users', 'teacher'), { ...newUser('teacher', `teacher${SCHOOL}`), role: 'admin' }));
    await assertFails(updateDoc(data(other(), 'users', 'other'), { role: 'admin' }));
  });
  it('一般資料與 LINE 設定仍可自行更新，但不能改別人', async () => {
    await assertSucceeds(updateDoc(data(teacher(), 'users', 'teacher'), { department: 'academic', jobTitle: '教學組長', name: '新名字' }));
    await assertSucceeds(updateDoc(data(teacher(), 'users', 'teacher'), { lineUserId: 'U1', lineNotifyEnabled: true, lineConnectedAt: 'now' }));
    await assertSucceeds(updateDoc(data(other(), 'users', 'other'), { name: '保留既有 role' }));
    await assertFails(updateDoc(data(teacher(), 'users', 'other'), { name: '惡作劇' }));
  });
  it('新同仁可用學校帳號註冊；夾帶權限、冒用信箱、校外帳號都會被擋', async () => {
    const db = google('new', `new${SCHOOL}`);
    await assertFails(setDoc(data(db, 'users', 'new'), { ...newUser('new', `new${SCHOOL}`), role: 'admin' }));
    await assertFails(setDoc(data(db, 'users', 'new'), newUser('new', `admin${SCHOOL}`)));
    await assertFails(setDoc(data(db, 'users', 'someone'), newUser('new', `new${SCHOOL}`)));
    await assertSucceeds(getDoc(data(db, 'users', 'new')));
    await assertSucceeds(setDoc(data(db, 'users', 'new'), newUser('new', `new${SCHOOL}`)));
    await assertFails(setDoc(data(outsider(), 'users', 'outsider'), newUser('outsider', 'outsider@example.com')));
  });
  it('匿名身分不能建立或修改使用者', async () => {
    await assertFails(updateDoc(data(anonymous(), 'users', 'anon'), { name: 'x' }));
    await assertFails(setDoc(data(anonymous(), 'users', 'anon'), { username: 'x', role: 'admin' }));
  });
  it('管理員可調整權限、停用與刪除', async () => {
    await assertSucceeds(updateDoc(data(admin(), 'users', 'teacher'), { role: 'admin' }));
    await assertSucceeds(updateDoc(data(admin(), 'users', 'teacher'), { disabled: true }));
    await assertSucceeds(deleteDoc(data(admin(), 'users', 'other')));
  });
  it('管理員文件存在，但不是以驗證過的 Google 登入時不算管理員', async () => {
    const unverified = google('admin', `admin${SCHOOL}`, { email_verified: false });
    const password = google('admin', `admin${SCHOOL}`, { firebase: { sign_in_provider: 'password' } });
    await assertFails(updateDoc(data(unverified, 'users', 'teacher'), { role: 'admin' }));
    await assertFails(updateDoc(data(password, 'users', 'teacher'), { role: 'admin' }));
  });
});

describe('行政系統行程與留言', () => {
  it('同仁可建立、編輯、移到回收站、復原並永久刪除自己的行程', async () => {
    const db = teacher();
    await assertSucceeds(setDoc(data(db, 'school_events', 'e2'), event('teacher')));
    await assertSucceeds(updateDoc(data(db, 'school_events', 'e2'), { title: '改名', pinned: true, updatedAt: 'now' }));
    await assertSucceeds(updateDoc(data(db, 'school_events', 'e2'), { completedBy: arrayUnion('teacher'), isGloballyCompleted: true }));
    await assertSucceeds(updateDoc(data(db, 'school_events', 'e2'), { deletedAt: 'now', deletedBy: 'teacher', deletedByName: '測試者' }));
    await assertSucceeds(updateDoc(data(db, 'school_events', 'e2'), { deletedAt: null, deletedBy: null, deletedByName: null }));
    await assertSucceeds(deleteDoc(data(db, 'school_events', 'e2')));
  });
  it('其他同仁只能標記已讀與完成，不能改內容、刪除或冒名建立', async () => {
    const db = other();
    await assertSucceeds(updateDoc(data(db, 'school_events', 'e1'), { readBy: arrayUnion('other') }));
    await assertSucceeds(updateDoc(data(db, 'school_events', 'e1'), { completedBy: arrayUnion('other') }));
    await assertFails(updateDoc(data(db, 'school_events', 'e1'), { title: '被改' }));
    await assertFails(updateDoc(data(db, 'school_events', 'e1'), { deletedAt: 'now' }));
    await assertFails(deleteDoc(data(db, 'school_events', 'e1')));
    await assertFails(setDoc(data(db, 'school_events', 'e3'), event('teacher')));
  });
  it('匿名、校外與停用帳號不能寫入任何資料', async () => {
    for (const [db, uid] of [[anonymous(), 'anon'], [outsider(), 'outsider'], [disabled(), 'disabled']]) {
      await assertFails(setDoc(data(db, 'school_events', 'x'), event(uid)));
      await assertFails(updateDoc(data(db, 'school_events', 'e1'), { readBy: arrayUnion(uid) }));
      await assertFails(deleteDoc(data(db, 'school_events', 'e1')));
      await assertFails(addDoc(list(db, 'school_events', 'e1', 'comments'), { authorId: uid, content: 'x' }));
      await assertFails(addDoc(list(db, 'reminders'), { userId: uid }));
      await assertFails(addDoc(list(db, 'tags'), { name: 'x', createdBy: uid }));
      await assertFails(addDoc(list(db, 'event_templates'), { name: 'x', createdBy: uid }));
    }
  });
  it('名單內的既有校外 Google 帳號仍可使用', async () => {
    await assertSucceeds(getDocs(list(legacyGmail(), 'school_events')));
    await assertSucceeds(setDoc(data(legacyGmail(), 'school_events', 'e4'), event('legacy')));
    await assertFails(setDoc(data(google('legacy', 'changed@example.com'), 'school_events', 'e5'), event('legacy')));
  });
  it('留言只能以自己名義新增，並只能改刪自己的；管理員可刪', async () => {
    await assertSucceeds(addDoc(list(other(), 'school_events', 'e1', 'comments'), { authorId: 'other', content: '收到' }));
    await assertFails(addDoc(list(other(), 'school_events', 'e1', 'comments'), { authorId: 'teacher', content: '冒名' }));
    await assertFails(updateDoc(data(other(), 'school_events', 'e1', 'comments', 'c1'), { content: 'x' }));
    await assertSucceeds(updateDoc(data(teacher(), 'school_events', 'e1', 'comments', 'c1'), { content: '修改' }));
    await assertSucceeds(deleteDoc(data(admin(), 'school_events', 'e1', 'comments', 'c1')));
  });
});

describe('行政系統提醒、標籤、範本', () => {
  it('提醒只有本人與管理員能存取', async () => {
    const mine = db => query(list(db, 'reminders'), where('userId', '==', 'teacher'));
    await assertSucceeds(getDocs(mine(teacher())));
    await assertSucceeds(updateDoc(data(teacher(), 'reminders', 'r1'), { browserNotified: true }));
    await assertSucceeds(addDoc(list(teacher(), 'reminders'), { userId: 'teacher', eventId: 'e1' }));
    await assertFails(getDocs(mine(other())));
    await assertFails(getDocs(list(anonymous(), 'reminders')));
    await assertFails(deleteDoc(data(other(), 'reminders', 'r1')));
    await assertSucceeds(deleteDoc(data(teacher(), 'reminders', 'r1')));
  });
  it('標籤與範本維持原本分工', async () => {
    await assertSucceeds(addDoc(list(other(), 'tags'), { name: '活動', createdBy: 'other' }));
    await assertFails(deleteDoc(data(other(), 'tags', 't1')));
    await assertSucceeds(deleteDoc(data(admin(), 'tags', 't1')));
    await assertSucceeds(addDoc(list(other(), 'event_templates'), { createdBy: 'other', name: 'x' }));
    await assertFails(deleteDoc(data(other(), 'event_templates', 'p1')));
    await assertSucceeds(deleteDoc(data(teacher(), 'event_templates', 'p1')));
  });
  it('管理員可完整匯出與還原備份', async () => {
    for (const name of ['users', 'school_events', 'tags', 'event_templates', 'reminders']) {
      await assertSucceeds(getDocs(list(admin(), name)));
    }
    await assertSucceeds(setDoc(data(admin(), 'school_events', 'restored'), event('someone-else')));
    await assertSucceeds(setDoc(data(admin(), 'reminders', 'restored'), { userId: 'someone-else' }));
    await assertSucceeds(deleteDoc(data(admin(), 'school_events', 'e1')));
  });
  it('LINE 追蹤者記錄只有管理員能讀', async () => {
    await assertFails(getDoc(doc(anonymous(), 'line_followers', 'f1')));
    await assertFails(getDoc(doc(teacher(), 'line_followers', 'f1')));
    await assertSucceeds(getDoc(doc(admin(), 'line_followers', 'f1')));
  });
});

describe('行政系統讀取', () => {
  it('未登入一律不能讀；同仁可讀名單、行程與留言', async () => {
    const publicDb = testEnv.unauthenticatedContext().firestore();
    for (const path of [['users'], ['school_events'], ['tags'], ['event_templates'], ['school_events', 'e1', 'comments']]) {
      await assertFails(getDocs(list(publicDb, ...path)));
      await assertSucceeds(getDocs(list(teacher(), ...path)));
    }
  });
  it('匿名、校外與停用帳號都不能讀；新同仁註冊前可先讀取', async () => {
    for (const db of [anonymous(), outsider(), disabled()]) {
      for (const path of [['users'], ['school_events'], ['tags'], ['event_templates'], ['reminders'], ['school_events', 'e1', 'comments']]) {
        await assertFails(getDocs(list(db, ...path)));
      }
    }
    await assertSucceeds(getDocs(list(google('new', `new${SCHOOL}`), 'users')));
    await assertSucceeds(getDocs(list(legacyGmail(), 'users')));
  });
  it('不再接受寫入密碼欄位', async () => {
    await assertFails(updateDoc(data(teacher(), 'users', 'teacher'), { password: 'x' }));
  });
});
