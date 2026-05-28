const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const session = require('express-session');
const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const crypto = require('crypto');
const db = require('./db');
const email = require('./email');

const app = express();
app.set('trust proxy', 1); // Behind Opnsense/Caddy reverse proxy
const PORT = process.env.PORT || 3000;
const ADMIN_EMAIL = 'merouane.agar@gmail.com';

// ============================================================
// Configuration
// ============================================================
const API_BASE = process.env.API_BASE || 'https://opencode.ai/zen/go/v1';

// --- OpenCode API Key ---
let API_KEY = process.env.OPENCODE_GO_API_KEY || '';
if (!API_KEY) {
  try {
    const envContent = fs.readFileSync(path.join(os.homedir(), '.hermes', '.env'), 'utf-8');
    const match = envContent.match(/^OPENCODE_GO_API_KEY=(.+)$/m);
    if (match) API_KEY = match[1].trim();
  } catch (e) {
    console.warn('⚠️  Impossible de lire la clé API Hermes');
  }
}

// --- Auth Configuration ---
// File-based config for auth settings (persistent, not in .env)
const AUTH_CONFIG_PATH = path.join(__dirname, '.auth.json');

function loadAuthConfig() {
  try {
    if (fs.existsSync(AUTH_CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(AUTH_CONFIG_PATH, 'utf-8'));
    }
  } catch (e) { /* ignore */ }
  return {};
}

function saveAuthConfig(config) {
  const existing = loadAuthConfig();
  const merged = { ...existing, ...config };
  fs.writeFileSync(AUTH_CONFIG_PATH, JSON.stringify(merged, null, 2));
  return merged;
}

const authConfig = loadAuthConfig();

// Auth modes: 'password', 'google', 'both', or null (no auth)
const AUTHLESS_MODE = !authConfig.password && !authConfig.google_client_id;

// Local network bypass: skip auth for requests from RFC1918 / local addresses
const LOCAL_PATTERNS = [
  '127.0.0.1', '::1', '::ffff:127.0.0.1',
  '192.168.', '10.', '172.16.', '172.17.', '172.18.', '172.19.',
  '172.20.', '172.21.', '172.22.', '172.23.', '172.24.', '172.25.',
  '172.26.', '172.27.', '172.28.', '172.29.', '172.30.', '172.31.',
  '::ffff:192.168.', '::ffff:10.', '::ffff:172.',  // IPv4-mapped IPv6
];
function isLocalRequest(req) {
  const ip = req.ip || req.connection?.remoteAddress || '';
  return LOCAL_PATTERNS.some(p => ip.startsWith(p));
}

// Session secret (auto-generated, persisted)
let SESSION_SECRET = authConfig.session_secret;
if (!SESSION_SECRET) {
  SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  saveAuthConfig({ session_secret: SESSION_SECRET });
}

// ============================================================
// Express Session
// ============================================================
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: false,
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  }
}));

app.use(passport.initialize());
app.use(passport.session());

// ============================================================
// Passport: Serialization
// ============================================================
passport.serializeUser((user, done) => done(null, user.id));
passport.deserializeUser((id, done) => {
  const user = db.getUserById(id);
  done(null, user || null);
});

// ============================================================
// Passport: Google OAuth 2.0 Strategy
// ============================================================
if (authConfig.google_client_id && authConfig.google_client_secret) {
  passport.use(new GoogleStrategy({
    clientID: authConfig.google_client_id,
    clientSecret: authConfig.google_client_secret,
    callbackURL: authConfig.google_callback_url || `http://localhost:${PORT}/auth/google/callback`,
  }, (accessToken, refreshToken, profile, done) => {
    const user = db.findOrCreateGoogleUser(profile);
    if (!user) return done(null, false, { message: 'Erreur création utilisateur' });
    // Auto-promote admin
    if (user.email === ADMIN_EMAIL && user.role !== 'admin') {
      db.setUserRole(user.id, 'admin');
      user.role = 'admin';
    }
    // Check invitation for non-admin
    if (user.email !== ADMIN_EMAIL && !db.isEmailInvited(user.email)) {
      if (!db.hasPendingInvitation(user.email)) {
        return done(null, false, { message: 'Accès non autorisé. Contacte l\'administrateur.' });
      }
      // Accept the pending invitation
      try {
        const dbConn = db.getDb();
        const pendingRow = dbConn.prepare('SELECT token FROM invitations WHERE email = ? AND status = ?').get(user.email.toLowerCase().trim(), 'pending');
        if (pendingRow && pendingRow.token) {
          db.acceptInvitation(pendingRow.token);
        }
      } catch (e) {
        // Fallback: just continue
      }
    }
    return done(null, user);
  }));
}

// ============================================================
// --- Local user for auth bypass ---
function ensureLocalUser() {
  let localUser = db.getUserByEmail('local@chatui');
  if (!localUser) {
    localUser = db.findOrCreateGoogleUser({
      id: 'local-bypass',
      emails: [{ value: 'local@chatui' }],
      displayName: 'Utilisateur Local'
    });
    db.setUserRole(localUser.id, 'admin');
  }
  return localUser;
}

// Auth Middleware
// ============================================================
function isAuthenticated(req, res, next) {
  if (AUTHLESS_MODE || isLocalRequest(req)) {
    // Attach a local user so conversation routes have a valid req.user
    if (!req.user) req.user = ensureLocalUser();
    return next();
  }
  if (req.isAuthenticated()) return next();
  // API routes return 401 instead of redirect
  if (req.path.startsWith('/api/')) {
    return res.status(401).json({ error: 'Authentification requise', login_url: '/login' });
  }
  res.redirect('/login');
}

function isAdmin(req, res, next) {
  if (AUTHLESS_MODE || isLocalRequest(req)) {
    if (!req.user) req.user = ensureLocalUser();
    return next();
  }
  if (req.isAuthenticated() && req.user && req.user.role === 'admin') return next();
  return res.status(403).json({ error: 'Accès réservé à l\'administrateur' });
}

// ============================================================
// Middleware
// ============================================================
app.use(express.json());

// Serve login page (unprotected)
app.get('/login', (req, res) => {
  if (AUTHLESS_MODE || isLocalRequest(req)) return res.redirect('/');
  if (req.isAuthenticated()) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// ============================================================
// Auth Routes
// ============================================================

// --- Password login ---
app.post('/auth/login', express.urlencoded({ extended: true }), (req, res) => {
  const { password } = req.body;
  if (authConfig.password && password === authConfig.password) {
    let localUser = db.getUserByEmail('admin@local');
    if (!localUser) {
      localUser = db.findOrCreateGoogleUser({
        id: 'local-admin',
        emails: [{ value: 'admin@local' }],
        displayName: 'Administrateur'
      });
      db.setUserRole(localUser.id, 'admin');
    }
    req.login(localUser, (err) => {
      if (err) return res.status(500).json({ error: 'Erreur de connexion' });
      return res.redirect('/');
    });
  } else {
    res.status(401).send(`
      <html><body style="background:#212121;color:#ececec;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh">
      <div style="text-align:center"><h2>❌ Mot de passe incorrect</h2><a href="/login" style="color:#b388ff">Réessayer</a></div>
      </body></html>
    `);
  }
});

// --- Google SSO ---
app.get('/auth/google',
  passport.authenticate('google', { scope: ['profile', 'email'], prompt: 'select_account' })
);

app.get('/auth/google/callback',
  passport.authenticate('google', { failureRedirect: '/login' }),
  (req, res) => { res.redirect('/'); }
);

// --- Logout ---
app.post('/auth/logout', (req, res) => {
  req.logout(() => { res.redirect('/login'); });
});
app.get('/auth/logout', (req, res) => {
  req.logout(() => { res.redirect('/login'); });
});

// --- Auth status (for the frontend) ---
app.get('/api/auth/status', (req, res) => {
  const isLocal = isLocalRequest(req);
  res.json({
    authenticated: AUTHLESS_MODE || isLocal || req.isAuthenticated(),
    user: req.user || null,
    authless: AUTHLESS_MODE,
    isLocal: isLocal,
    role: req.user?.role || null,
    methods: {
      password: !!authConfig.password,
      google: !!authConfig.google_client_id,
    }
  });
});

// ============================================================
// Protected API Routes
// ============================================================
app.get('/api/models', isAuthenticated, async (req, res) => {
  try {
    const resp = await fetch(`${API_BASE}/models`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    const data = await resp.json();
    // Si l'utilisateur n'est pas admin, filtrer les modèles Hermes
    if (req.user && req.user.role !== 'admin' && data.data) {
      data.data = data.data.filter(m => !m.id.includes('hermes'));
    }
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/chat', isAuthenticated, async (req, res) => {
  const { model, messages } = req.body;
  const stream = req.query.stream !== 'false';

  try {
    const resp = await fetch(`${API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: model || 'deepseek-v4-flash',
        messages,
        stream,
      }),
    });

    if (!resp.ok) {
      const text = await resp.text();
      return res.status(resp.status).json({ error: text });
    }

    if (stream && resp.headers.get('content-type')?.includes('text/event-stream')) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          res.write(chunk);
        }
      } finally {
        reader.releaseLock();
      }
      res.end();
    } else {
      const data = await resp.json();
      res.json(data);
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// Agent Router - Smart model selection (per-message routing)
// ============================================================

// Model profiles for routing decisions
const MODEL_TYPES = {
  'general':     ['deepseek-v4-flash', 'qwen3.5-plus', 'glm-5', 'glm-5.1'],
  'reasoning':   ['deepseek-v4-pro', 'qwen3.6-plus', 'hy3-preview'],
  'creative':    ['minimax-m2.7', 'minimax-m2.5'],
  'long_context':['kimi-k2.6', 'kimi-k2.5'],
};

function routeQuery(text, previousModel) {
  if (!text) return 'deepseek-v4-flash';
  const textLower = text.toLowerCase();
  const totalWords = text.split(/\s+/).length;

  // If it's a very short follow-up (like "oui", "non", "ok", "explique")
  // keep the previous model for coherence
  if (previousModel && totalWords < 5) {
    return previousModel;
  }

  // Greetings → fast
  if (text.length < 30 && /^(salut|bonjour|hello|hi|hey|coucou|yo|cc|bjr|test|merci)/i.test(textLower)) {
    return 'deepseek-v4-flash';
  }

  // Code detection
  const codeKeywords = /(\b(code|programmer|python|javascript|java|react|node|api|bug|debug|function|algorithme|compiler|terminal|git|docker|sql|html|css|script|backend|frontend|framework|npm|pip|import|export|class|const|let|var|def |function |async|await|import|require|module|console|print|return|if |else|for |while ))/gi;
  const codeScore = (text.match(codeKeywords) || []).length;
  const hasCodeBlock = text.includes('```');

  if (hasCodeBlock || codeScore >= 3 || (codeScore >= 2 && totalWords > 15)) {
    return 'deepseek-v4-pro';
  }

  // Math / reasoning / analysis
  const reasoningKeywords = /(\b(prouve|démontre|analyse|compare|calcule|raisonne|explique|pourquoi|comment|théorème|équation|dérivée|intégrale|logique|hypothèse|conclusion|argumente|synthèse|déduis|infère|justifie)\b)/gi;
  if ((text.match(reasoningKeywords) || []).length >= 2 && totalWords > 15) {
    return 'deepseek-v4-pro';
  }

  // Creative / storytelling
  const creativeKeywords = /(\b(histoire|poème|chanson|scénario|roman|nouvelle|conte|fiction|imagine|créatif|artistique|poésie|écris un|compose|invente|raconte)\b)/gi;
  if ((text.match(creativeKeywords) || []).length >= 2 || totalWords > 100) {
    return 'minimax-m2.7';
  }

  // Agent/delegation questions → reasoning for optimal handling
  const delegationKeywords = /(\b(agent|délégué|autre modèle|sous-agent|subagent|délégation|routage|router|changer de modèle|basculer|spécialisé)\b)/gi;
  if ((text.match(delegationKeywords) || []).length >= 1 && totalWords > 8) {
    return 'deepseek-v4-pro';
  }

  // Long context
  if (text.length > 800) {
    return 'kimi-k2.6';
  }

  // Default: if a previous model was used and the query doesn't strongly indicate
  // a different category, stay on the same model for conversation coherence
  if (previousModel) {
    return previousModel;
  }

  return 'deepseek-v4-flash';
}

app.post('/api/chat/router', isAuthenticated, async (req, res) => {
  const { messages } = req.body;
  const stream = req.query.stream !== 'false';

  try {
    // Step 1: Find which model was used last (if any)
    let previousModel = null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'assistant' && m.model) {
        previousModel = m.model;
        break;
      }
      if (m.role === 'user' && m.model_used) {
        previousModel = m.model_used;
        break;
      }
    }

    // Step 2: Route the LATEST user message to the best model
    const lastUserMsg = [...messages].reverse().find(m => m.role === 'user');
    const queryText = lastUserMsg?.content || '';
    const selectedModel = routeQuery(queryText, previousModel);

    // Step 3: Track model changes for the frontend
    const modelChanged = previousModel && previousModel !== selectedModel;

    // Step 4: Build the API messages WITHOUT locking into a single model
    // Instead of saying "Tu es connecté au modèle X", we tell the truth
    let systemMsg = 'Tu es un assistant IA utile. Tu réponds toujours en français.';
    if (modelChanged) {
      systemMsg += ` Note: le sujet a changé, j'ai basculé du modèle ${previousModel} vers ${selectedModel} qui est plus adapté.`;
    }

    const apiMessages = [
      { role: 'system', content: systemMsg },
      ...messages.map(m => {
        // Clean up any internal metadata before sending
        const clean = { role: m.role, content: m.content };
        // Keep the last assistant response for context
        return clean;
      }),
    ];

    // Step 5: Call the selected model with streaming
    const resp = await fetch(`${API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: selectedModel,
        messages: apiMessages,
        stream,
      }),
    });

    if (!resp.ok) {
      const text = await resp.text();
      return res.status(resp.status).json({ error: text });
    }

    if (stream && resp.headers.get('content-type')?.includes('text/event-stream')) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      // First event: model info
      res.write(`data: ${JSON.stringify({ model_used: selectedModel, model_changed: modelChanged, previous_model: previousModel })}\n\n`);

      // Then pipe the real stream
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(decoder.decode(value, { stream: true }));
        }
      } finally {
        reader.releaseLock();
      }
      res.end();
    } else {
      const data = await resp.json();
      data.model_used = selectedModel;
      data.model_changed = modelChanged;
      res.json(data);
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// Hermes Agent Bridge
// ============================================================
const { spawn } = require('child_process');

app.post('/api/chat/hermes', isAuthenticated, async (req, res) => {
  const { messages, conversation_id } = req.body;
  const stream = req.query.stream !== 'false';

  // Seul l'admin peut utiliser le modèle Hermes
  if (req.user && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Modèle Hermes réservé à l\'administrateur' });
  }

  const lastUser = [...messages].reverse().find(m => m.role === 'user');
  if (!lastUser) return res.status(400).json({ error: 'Message requis' });

  const convId = conversation_id || `web-${Date.now()}`;
  const userText = lastUser.content || '';

  try {
    const bridgePath = path.join(__dirname, 'hermes_bridge.py');
    const proc = spawn('python3', [bridgePath, convId, 'chat', userText], {
      cwd: __dirname,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    });

    if (stream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.write(`data: ${JSON.stringify({ model_used: 'hermes-agent', hermes: true })}\n\n`);
      
      proc.stdout.on('data', (data) => { if (!res.writableEnded) res.write(data.toString()); });
      proc.stderr.on('data', (data) => console.error(`[Hermes] ${data.toString().trim()}`));
      proc.on('close', () => { if (!res.writableEnded) res.end(); });
      proc.on('error', (err) => {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify({ error: err.message })}\n\ndata: [DONE]\n\n`);
          res.end();
        }
      });
    } else {
      let output = '';
      proc.stdout.on('data', (data) => { output += data.toString(); });
      proc.on('close', () => {
        let content = '';
        output.split('\n').filter(l => l.startsWith('data: ')).forEach(line => {
          const p = line.slice(6).trim();
          if (p === '[DONE]') return;
          try { const d = JSON.parse(p); content += d.choices?.[0]?.delta?.content || ''; } catch(e) {}
        });
        res.json({
          id: convId, object: 'chat.completion', model: 'hermes-agent',
          model_used: 'hermes-agent',
          choices: [{ index: 0, message: { role: 'assistant', content } }],
        });
      });
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// Auth config API (for the setup wizard)
// ============================================================
app.get('/api/auth/config', isAuthenticated, (req, res) => {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Seul l\'administrateur peut voir la config' });
  }
  res.json({
    has_password: !!authConfig.password,
    has_google: !!authConfig.google_client_id,
    google_email: authConfig.google_admin_email || null,
  });
});

// ============================================================
// Conversations API
// ============================================================

// Liste des conversations de l'utilisateur
app.get('/api/conversations', isAuthenticated, (req, res) => {
  const convs = db.getUserConversations(req.user?.id || 'local');
  res.json(convs);
});

// Créer une conversation
app.post('/api/conversations', isAuthenticated, (req, res) => {
  const { title } = req.body;
  const conv = db.createConversation(req.user?.id || 'local', title);
  res.json(conv);
});

// Récupérer les messages d'une conversation (AVEC vérification propriété)
app.get('/api/conversations/:id', isAuthenticated, (req, res) => {
  const conv = db.getConversation(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Conversation introuvable' });
  if (conv.user_id !== req.user?.id && req.user?.role !== 'admin')
    return res.status(403).json({ error: 'Accès refusé' });
  const messages = db.getConversationMessages(req.params.id);
  res.json({ conversation: conv, messages });
});

// Supprimer une conversation
app.delete('/api/conversations/:id', isAuthenticated, (req, res) => {
  const conv = db.getConversation(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Introuvable' });
  if (conv.user_id !== req.user?.id) return res.status(403).json({ error: 'Accès refusé' });
  db.deleteConversation(req.params.id);
  res.json({ success: true });
});

// Sauvegarder un message
app.post('/api/conversations/:id/messages', isAuthenticated, (req, res) => {
  const conv = db.getConversation(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Introuvable' });
  if (conv.user_id !== req.user?.id) return res.status(403).json({ error: 'Accès refusé' });
  const { role, content, model } = req.body;
  const msg = db.addMessage(req.params.id, role, content, model);
  res.json(msg);
});

// Définir le titre d'une conversation
app.patch('/api/conversations/:id', isAuthenticated, (req, res) => {
  const conv = db.getConversation(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Introuvable' });
  if (conv.user_id !== req.user?.id) return res.status(403).json({ error: 'Accès refusé' });
  if (req.body.title) {
    db.updateConversationTitle(req.params.id, req.body.title);
  }
  // Ignorer silencieusement les autres champs (model, etc.)
  res.json({ success: true });
});

// ============================================================
// Admin API
// ============================================================

// Liste des utilisateurs (admin only)
app.get('/api/admin/users', isAuthenticated, isAdmin, (req, res) => {
  const users = db.listUsers();
  res.json(users);
});

// Supprimer un utilisateur (admin only)
app.delete('/api/admin/users/:id', isAuthenticated, isAdmin, (req, res) => {
  db.deleteUser(Number(req.params.id));
  res.json({ success: true });
});

// Changer le rôle (admin only)
app.patch('/api/admin/users/:id/role', isAuthenticated, isAdmin, (req, res) => {
  db.setUserRole(Number(req.params.id), req.body.role);
  res.json({ success: true });
});

// Créer une invitation (admin only)
app.post('/api/admin/invitations', isAuthenticated, isAdmin, async (req, res) => {
  const { email: targetEmail } = req.body;
  if (!targetEmail) return res.status(400).json({ error: 'Email requis' });
  if (db.getUserByEmail(targetEmail)) return res.status(400).json({ error: 'Cet utilisateur existe déjà' });
  const inv = db.createInvitation(targetEmail, req.user?.id || 'local');
  const link = `${req.protocol}://${req.get('host')}/accept?token=${inv.token}`;
  
  // Envoyer l'email (asynchrone, ne bloque pas la réponse)
  const emailResult = await email.sendInvitationEmail(targetEmail, link, req.user?.name || 'L\'administrateur');
  
  res.json({ ...inv, link, email_sent: emailResult.sent, email_error: emailResult.error || null });
});

// Renvoyer un email d'invitation (admin only)
app.post('/api/admin/invitations/:id/resend', isAuthenticated, isAdmin, async (req, res) => {
  const invs = db.listInvitations();
  const inv = invs.find(i => i.id === Number(req.params.id));
  if (!inv) return res.status(404).json({ error: 'Invitation introuvable' });
  if (inv.status !== 'pending') return res.status(400).json({ error: 'Cette invitation a déjà été utilisée ou révoquée' });
  const link = `${req.protocol}://${req.get('host')}/accept?token=${inv.token}`;
  const emailResult = await email.sendInvitationEmail(inv.email, link, req.user?.name || 'L\'administrateur');
  res.json({ ...inv, link, email_sent: emailResult.sent, email_error: emailResult.error || null });
});

// Liste des invitations (admin only)
app.get('/api/admin/invitations', isAuthenticated, isAdmin, (req, res) => {
  const invs = db.listInvitations();
  res.json(invs);
});

// Révoquer une invitation (admin only)
app.delete('/api/admin/invitations/:id', isAuthenticated, isAdmin, (req, res) => {
  db.revokeInvitation(Number(req.params.id));
  res.json({ success: true });
});

// ============================================================
// Accept Invitation
// ============================================================

app.get('/accept', (req, res) => {
  const { token } = req.query;
  if (!token) return res.redirect('/login?error=Lien+invalide');
  const inv = db.getInvitationByToken(token);
  if (!inv) return res.redirect('/login?error=Invitation+expirée+ou+invalide');
  res.sendFile(path.join(__dirname, 'public', 'accept-invitation.html'));
});

app.post('/api/accept-invitation', express.json(), (req, res) => {
  const { token } = req.body;
  const inv = db.getInvitationByToken(token);
  if (!inv) return res.status(400).json({ error: 'Invitation invalide ou expirée' });
  res.json({ email: inv.email, valid: true });
});

// ============================================================
// Static files (protected)
// ============================================================
app.use(express.static(path.join(__dirname, 'public'), {
  index: false, // we serve index manually
}));
app.get('/', isAuthenticated, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ============================================================
// Start
// ============================================================
app.listen(PORT, '0.0.0.0', () => {
  console.log(`✨ Chat UI démarrée sur http://localhost:${PORT}`);
  console.log(`   API endpoint: ${API_BASE}`);
  if (authConfig.google_client_id) {
    const effectiveCallback = authConfig.google_callback_url || `http://localhost:${PORT}/auth/google/callback`;
    console.log(`   🔑 Google SSO callback URL: ${effectiveCallback}`);
  }
  if (AUTHLESS_MODE) {
    console.log('   🔓 Mode sans authentification');
    console.log('   💡 Pour activer l\'auth: créez .auth.json avec un mot de passe');
    console.log('      {"password": "monmotdepasse"}');
  } else {
    console.log(`   🔒 Auth: ${authConfig.password ? 'mot de passe' : ''}${authConfig.password && authConfig.google_client_id ? ' + ' : ''}${authConfig.google_client_id ? 'Google SSO' : ''}`);
  }
});
