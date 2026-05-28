// ============================================================
// Database Layer — SQLite (Node 22 built-in)
// ============================================================
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const crypto = require('crypto');

const DB_PATH = path.join(__dirname, 'chatui.db');

let db;

function getDb() {
  if (!db) {
    db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA journal_mode=WAL');
    db.exec('PRAGMA foreign_keys=ON');
    initSchema();
  }
  return db;
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      google_id TEXT UNIQUE,
      email TEXT UNIQUE NOT NULL,
      name TEXT,
      role TEXT DEFAULT 'user' CHECK(role IN ('admin','user')),
      invited_by INTEGER,
      created_at TEXT DEFAULT (datetime('now')),
      last_login TEXT,
      FOREIGN KEY (invited_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,
      token TEXT UNIQUE NOT NULL,
      invited_by INTEGER NOT NULL,
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending','accepted','expired')),
      created_at TEXT DEFAULT (datetime('now')),
      expires_at TEXT DEFAULT (datetime('now', '+7 days')),
      FOREIGN KEY (invited_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      title TEXT DEFAULT 'Nouvelle conversation',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user','assistant','system')),
      content TEXT,
      model TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id);
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_invitations_email ON invitations(email);
    CREATE INDEX IF NOT EXISTS idx_invitations_token ON invitations(token);
  `);
}

// ── Users ──────────────────────────────────────────────

function findOrCreateGoogleUser(profile) {
  const db = getDb();
  const email = profile.emails?.[0]?.value;
  const googleId = profile.id;
  const name = profile.displayName || email;

  // Check if user exists by google_id OR email
  let user = db.prepare('SELECT * FROM users WHERE google_id = ? OR email = ?').get(googleId, email);

  if (user) {
    // Update google_id if they logged in with a different method before
    if (!user.google_id) {
      db.prepare('UPDATE users SET google_id = ?, last_login = datetime(\'now\') WHERE id = ?').run(googleId, user.id);
    } else {
      db.prepare('UPDATE users SET last_login = datetime(\'now\') WHERE id = ?').run(user.id);
    }
    return { ...user };
  }

  // Create new user
  const info = db.prepare(
    'INSERT INTO users (google_id, email, name, role) VALUES (?, ?, ?, ?)'
  ).run(googleId, email, name, 'user');

  return db.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
}

function getUserById(id) {
  const db = getDb();
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function getUserByEmail(email) {
  const db = getDb();
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email);
}

function listUsers() {
  const db = getDb();
  return db.prepare('SELECT id, email, name, role, invited_by, created_at, last_login FROM users ORDER BY created_at DESC').all();
}

function setUserRole(userId, role) {
  const db = getDb();
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
}

function deleteUser(userId) {
  const db = getDb();
  db.prepare('DELETE FROM conversations WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
}

// ── Invitations ────────────────────────────────────────

function createInvitation(email, invitedBy) {
  const db = getDb();
  const token = crypto.randomBytes(24).toString('hex');
  const info = db.prepare(
    'INSERT INTO invitations (email, token, invited_by) VALUES (?, ?, ?)'
  ).run(email.toLowerCase().trim(), token, invitedBy);
  return db.prepare('SELECT * FROM invitations WHERE id = ?').get(Number(info.lastInsertRowid));
}

function getInvitationByToken(token) {
  const db = getDb();
  return db.prepare(
    "SELECT * FROM invitations WHERE token = ? AND status = 'pending' AND expires_at > datetime('now')"
  ).get(token);
}

function acceptInvitation(token) {
  const db = getDb();
  db.prepare("UPDATE invitations SET status = 'accepted' WHERE token = ?").run(token);
}

function listInvitations() {
  const db = getDb();
  return db.prepare('SELECT * FROM invitations ORDER BY created_at DESC').all();
}

function revokeInvitation(id) {
  const db = getDb();
  db.prepare("UPDATE invitations SET status = 'expired' WHERE id = ?").run(id);
}

function isEmailInvited(email) {
  const db = getDb();
  const inv = db.prepare(
    "SELECT * FROM invitations WHERE email = ? AND status = 'accepted'"
  ).get(email.toLowerCase().trim());
  return !!inv;
}

function hasPendingInvitation(email) {
  const db = getDb();
  const inv = db.prepare(
    "SELECT * FROM invitations WHERE email = ? AND status = 'pending' AND expires_at > datetime('now')"
  ).get(email.toLowerCase().trim());
  return !!inv;
}

// ── Conversations ──────────────────────────────────────

function createConversation(userId, title) {
  const db = getDb();
  const id = crypto.randomUUID();
  db.prepare(
    'INSERT INTO conversations (id, user_id, title) VALUES (?, ?, ?)'
  ).run(id, userId, title || 'Nouvelle conversation');
  return db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
}

function getUserConversations(userId) {
  const db = getDb();
  return db.prepare(
    `SELECT c.*, (SELECT COUNT(*) FROM messages WHERE conversation_id = c.id) as message_count
     FROM conversations c WHERE c.user_id = ?
     ORDER BY c.updated_at DESC`
  ).all(userId);
}

function getConversation(convId) {
  const db = getDb();
  return db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
}

function updateConversationTitle(convId, title) {
  const db = getDb();
  if (!title) title = 'Nouvelle conversation';
  db.prepare(
    "UPDATE conversations SET title = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(String(title), String(convId));
}

function deleteConversation(convId) {
  const db = getDb();
  db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(convId);
  db.prepare('DELETE FROM conversations WHERE id = ?').run(convId);
}

// ── Messages ───────────────────────────────────────────

function addMessage(conversationId, role, content, model) {
  const db = getDb();
  const info = db.prepare(
    'INSERT INTO messages (conversation_id, role, content, model) VALUES (?, ?, ?, ?)'
  ).run(conversationId, role, content, model || null);
  // Touch updated_at on conversation
  db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(conversationId);
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(info.lastInsertRowid));
}

function getConversationMessages(convId) {
  const db = getDb();
  return db.prepare(
    'SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC'
  ).all(convId);
}

// ── Admin check ────────────────────────────────────────

function isAdminEmail(email) {
  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE email = ? AND role = ?').get(email, 'admin');
  return !!user;
}

// ── Cleanup ────────────────────────────────────────────

function close() {
  if (db) {
    db.close();
    db = null;
  }
}

module.exports = {
  getDb,
  findOrCreateGoogleUser,
  getUserById,
  getUserByEmail,
  listUsers,
  setUserRole,
  deleteUser,
  createInvitation,
  getInvitationByToken,
  acceptInvitation,
  listInvitations,
  revokeInvitation,
  isEmailInvited,
  hasPendingInvitation,
  createConversation,
  getUserConversations,
  getConversation,
  updateConversationTitle,
  deleteConversation,
  addMessage,
  getConversationMessages,
  isAdminEmail,
  close,
};
