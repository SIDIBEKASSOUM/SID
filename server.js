'use strict';
/**
 * MonStock — Serveur Central API v6.0
 * Déployé sur Railway — Synchronisation multi-postes
 */
const express  = require('express');
const cors     = require('cors');
const crypto   = require('crypto');
const path     = require('path');
const fs       = require('fs');

// ── Base de données ──────────────────────────────────────────
// Sur Railway on utilise better-sqlite3 (fichier persistant via volume)
let db;
try {
  const Database = require('better-sqlite3');
  const DB_PATH  = process.env.DB_PATH || path.join(__dirname, 'monstock.db');
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  console.log('[MonStock] DB:', DB_PATH);
} catch(e) {
  console.error('[MonStock] Erreur DB:', e.message);
  process.exit(1);
}

// ── Helpers DB ───────────────────────────────────────────────
const dbGet = (sql, p=[]) => db.prepare(sql).get(...p);
const dbAll = (sql, p=[]) => db.prepare(sql).all(...p);
const dbRun = (sql, p=[]) => db.prepare(sql).run(...p);

function hashPwd(pwd) {
  return crypto.createHash('sha256').update(pwd + 'sf_salt_v4').digest('hex');
}

// ── Schema ───────────────────────────────────────────────────
function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      address TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      created_at TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL DEFAULT 0,
      company TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'user',
      warehouse_id INTEGER DEFAULT 0,
      created_at TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS warehouses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL DEFAULT '',
      location TEXT DEFAULT '',
      manager TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL DEFAULT '',
      contact TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      address TEXT DEFAULT '',
      category TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL DEFAULT '',
      cat TEXT NOT NULL DEFAULT '',
      qty INTEGER NOT NULL DEFAULT 0,
      price REAL NOT NULL DEFAULT 0,
      min_qty INTEGER NOT NULL DEFAULT 0,
      supplier TEXT NOT NULL DEFAULT '',
      supplier_id INTEGER DEFAULT 0,
      warehouse_id INTEGER DEFAULT 0,
      barcode TEXT DEFAULT '',
      unit TEXT DEFAULT 'pcs',
      buy_price REAL DEFAULT 0,
      created_at TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL DEFAULT 0,
      product_id INTEGER NOT NULL DEFAULT 0,
      product_name TEXT DEFAULT '',
      warehouse_id INTEGER DEFAULT 0,
      warehouse_name TEXT DEFAULT '',
      type TEXT NOT NULL DEFAULT 'in',
      qty INTEGER NOT NULL DEFAULT 0,
      reason TEXT DEFAULT '',
      ref TEXT DEFAULT '',
      user_id INTEGER DEFAULT 0,
      user_name TEXT DEFAULT '',
      created_at TEXT DEFAULT '',
      sync_id TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL DEFAULT 0,
      user_id INTEGER NOT NULL DEFAULT 0,
      num TEXT NOT NULL DEFAULT '',
      client TEXT NOT NULL DEFAULT '',
      client_phone TEXT DEFAULT '',
      client_email TEXT DEFAULT '',
      date TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      total REAL NOT NULL DEFAULT 0,
      discount REAL DEFAULT 0,
      tax REAL DEFAULT 0,
      warehouse_id INTEGER DEFAULT 0,
      created_at TEXT DEFAULT '',
      sync_id TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL DEFAULT 0,
      product_id INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL DEFAULT '',
      qty INTEGER NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      discount REAL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL DEFAULT 0,
      user_id INTEGER DEFAULT 0,
      num TEXT NOT NULL DEFAULT '',
      order_id INTEGER DEFAULT 0,
      client TEXT NOT NULL DEFAULT '',
      client_phone TEXT DEFAULT '',
      client_email TEXT DEFAULT '',
      client_address TEXT DEFAULT '',
      date TEXT NOT NULL DEFAULT '',
      due_date TEXT DEFAULT '',
      subtotal REAL DEFAULT 0,
      discount REAL DEFAULT 0,
      tax REAL DEFAULT 0,
      total REAL DEFAULT 0,
      paid REAL DEFAULT 0,
      status TEXT DEFAULT 'unpaid',
      notes TEXT DEFAULT '',
      warehouse_id INTEGER DEFAULT 0,
      created_at TEXT DEFAULT '',
      sync_id TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL DEFAULT 0,
      product_id INTEGER DEFAULT 0,
      description TEXT DEFAULT '',
      qty INTEGER NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      discount REAL DEFAULT 0,
      total REAL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL DEFAULT 0,
      user_id INTEGER NOT NULL DEFAULT 0,
      num TEXT NOT NULL DEFAULT '',
      order_id INTEGER NOT NULL DEFAULT 0,
      order_num TEXT NOT NULL DEFAULT '',
      client TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL DEFAULT '',
      amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      warehouse_id INTEGER DEFAULT 0,
      created_at TEXT DEFAULT '',
      sync_id TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL DEFAULT 0,
      key TEXT NOT NULL DEFAULT '',
      value TEXT DEFAULT '',
      UNIQUE(company_id, key)
    );
    CREATE TABLE IF NOT EXISTS sync_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER NOT NULL DEFAULT 0,
      poste_id TEXT DEFAULT '',
      table_name TEXT DEFAULT '',
      action TEXT DEFAULT '',
      record_id INTEGER DEFAULT 0,
      sync_id TEXT DEFAULT '',
      synced_at TEXT DEFAULT ''
    );
  `);
  console.log('[MonStock] Schema prêt.');
}

// ── App Express ──────────────────────────────────────────────
const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Clé API simple (définie dans les variables d'environnement Railway)
const API_KEY = process.env.API_KEY || 'monstock_api_key_2026';

function authMiddleware(req, res, next) {
  const key = req.headers['x-api-key'];
  if (key !== API_KEY) return res.status(401).json({ ok: false, error: 'Non autorisé.' });
  next();
}
app.use('/api', authMiddleware);

// ── Health check ─────────────────────────────────────────────
app.get('/', (_req, res) => res.json({ ok: true, app: 'MonStock Server v6.0', time: new Date().toISOString() }));

// ── AUTH ─────────────────────────────────────────────────────
app.post('/api/register', (req, res) => {
  try {
    const { company, name, email, password } = req.body;
    if (!company || !name || !email || !password) return res.json({ ok: false, error: 'Champs requis.' });
    const exists = dbGet('SELECT id FROM users WHERE email=?', [email.toLowerCase()]);
    if (exists) return res.json({ ok: false, error: 'Email déjà utilisé.' });
    let co = dbGet('SELECT id FROM companies WHERE name=?', [company.trim()]);
    if (!co) {
      const r = dbRun('INSERT INTO companies (name,created_at) VALUES (?,?)', [company.trim(), new Date().toISOString()]);
      co = { id: r.lastInsertRowid };
    }
    const r = dbRun('INSERT INTO users (company_id,company,name,email,password,role,created_at) VALUES (?,?,?,?,?,?,?)',
      [co.id, company.trim(), name.trim(), email.toLowerCase(), hashPwd(password), 'admin', new Date().toISOString()]);
    dbRun('INSERT INTO warehouses (company_id,name,location,created_at) VALUES (?,?,?,?)',
      [co.id, 'Dépôt Principal', 'Siège', new Date().toISOString()]);
    const user = dbGet('SELECT id,company_id,company,name,email,role,warehouse_id FROM users WHERE id=?', [r.lastInsertRowid]);
    return res.json({ ok: true, user });
  } catch(e) { return res.json({ ok: false, error: e.message }); }
});

app.post('/api/login', (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.json({ ok: false, error: 'Champs requis.' });
    const user = dbGet('SELECT id,company_id,company,name,email,role,warehouse_id FROM users WHERE email=? AND password=?',
      [email.toLowerCase(), hashPwd(password)]);
    if (!user) return res.json({ ok: false, error: 'Email ou mot de passe incorrect.' });
    return res.json({ ok: true, user });
  } catch(e) { return res.json({ ok: false, error: e.message }); }
});

// ── SYNC PRINCIPAL ───────────────────────────────────────────
// Le poste envoie toutes ses données locales → serveur les fusionne
// Le serveur renvoie toutes les données manquantes → poste se met à jour

app.post('/api/sync', (req, res) => {
  try {
    const { companyId, posteId, payload } = req.body;
    if (!companyId || !posteId) return res.json({ ok: false, error: 'companyId et posteId requis.' });

    const now = new Date().toISOString();
    const pushed = { movements: 0, orders: 0, invoices: 0, receipts: 0, products: 0 };

    // ── 1. PUSH : données du poste → serveur ──
    // Produits (upsert par barcode)
    for (const p of (payload.products || [])) {
      const exists = dbGet('SELECT id FROM products WHERE company_id=? AND barcode=?', [companyId, p.barcode]);
      if (!exists) {
        dbRun(`INSERT OR IGNORE INTO products (company_id,name,cat,qty,price,min_qty,supplier,supplier_id,warehouse_id,barcode,unit,buy_price,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [companyId, p.name||'', p.cat||'', p.qty||0, p.price||0, p.min_qty||0, p.supplier||'', p.supplier_id||0, p.warehouse_id||0, p.barcode||'', p.unit||'pcs', p.buy_price||0, p.created_at||now]);
        pushed.products++;
      } else {
        // Mettre à jour le stock seulement
        dbRun('UPDATE products SET qty=? WHERE company_id=? AND barcode=?', [p.qty, companyId, p.barcode]);
      }
    }

    // Mouvements (par sync_id pour éviter les doublons)
    for (const m of (payload.movements || [])) {
      if (!m.sync_id) continue;
      const exists = dbGet('SELECT id FROM movements WHERE sync_id=?', [m.sync_id]);
      if (!exists) {
        dbRun(`INSERT INTO movements (company_id,product_id,product_name,warehouse_id,warehouse_name,type,qty,reason,ref,user_id,user_name,created_at,sync_id)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [companyId, m.product_id||0, m.product_name||'', m.warehouse_id||0, m.warehouse_name||'', m.type||'in', m.qty||0, m.reason||'', m.ref||'', m.user_id||0, m.user_name||'', m.created_at||now, m.sync_id]);
        pushed.movements++;
      }
    }

    // Commandes (par sync_id)
    for (const o of (payload.orders || [])) {
      if (!o.sync_id) continue;
      const exists = dbGet('SELECT id FROM orders WHERE sync_id=?', [o.sync_id]);
      if (!exists) {
        const r = dbRun(`INSERT INTO orders (company_id,user_id,num,client,client_phone,client_email,date,note,status,total,discount,tax,warehouse_id,created_at,sync_id)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [companyId, o.user_id||0, o.num||'', o.client||'', o.client_phone||'', o.client_email||'', o.date||'', o.note||'', o.status||'pending', o.total||0, o.discount||0, o.tax||0, o.warehouse_id||0, o.created_at||now, o.sync_id]);
        for (const it of (o.items||[])) {
          dbRun('INSERT INTO order_items (order_id,product_id,name,qty,unit_price,discount) VALUES (?,?,?,?,?,?)',
            [r.lastInsertRowid, it.product_id||0, it.name||'', it.qty||1, it.unit_price||0, it.discount||0]);
        }
        pushed.orders++;
      } else {
        // Mettre à jour le statut si changé
        dbRun('UPDATE orders SET status=? WHERE sync_id=? AND status!=?', [o.status, o.sync_id, o.status]);
      }
    }

    // Factures (par sync_id)
    for (const inv of (payload.invoices || [])) {
      if (!inv.sync_id) continue;
      const exists = dbGet('SELECT id FROM invoices WHERE sync_id=?', [inv.sync_id]);
      if (!exists) {
        const r = dbRun(`INSERT INTO invoices (company_id,user_id,num,order_id,client,client_phone,client_email,client_address,date,due_date,subtotal,discount,tax,total,paid,status,notes,warehouse_id,created_at,sync_id)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [companyId, inv.user_id||0, inv.num||'', inv.order_id||0, inv.client||'', inv.client_phone||'', inv.client_email||'', inv.client_address||'', inv.date||'', inv.due_date||'', inv.subtotal||0, inv.discount||0, inv.tax||0, inv.total||0, inv.paid||0, inv.status||'unpaid', inv.notes||'', inv.warehouse_id||0, inv.created_at||now, inv.sync_id]);
        for (const it of (inv.items||[])) {
          dbRun('INSERT INTO invoice_items (invoice_id,product_id,description,qty,unit_price,discount,total) VALUES (?,?,?,?,?,?,?)',
            [r.lastInsertRowid, it.product_id||0, it.description||'', it.qty||1, it.unit_price||0, it.discount||0, it.total||0]);
        }
        pushed.invoices++;
      } else {
        dbRun('UPDATE invoices SET paid=?,status=? WHERE sync_id=?', [inv.paid||0, inv.status||'unpaid', inv.sync_id]);
      }
    }

    // Reçus (par sync_id)
    for (const r of (payload.receipts || [])) {
      if (!r.sync_id) continue;
      const exists = dbGet('SELECT id FROM receipts WHERE sync_id=?', [r.sync_id]);
      if (!exists) {
        dbRun(`INSERT INTO receipts (company_id,user_id,num,order_id,order_num,client,date,amount,status,warehouse_id,created_at,sync_id)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          [companyId, r.user_id||0, r.num||'', r.order_id||0, r.order_num||'', r.client||'', r.date||'', r.amount||0, r.status||'pending', r.warehouse_id||0, r.created_at||now, r.sync_id]);
        pushed.receipts++;
      } else {
        dbRun('UPDATE receipts SET status=? WHERE sync_id=?', [r.status, r.sync_id]);
      }
    }

    // Log sync
    dbRun('INSERT INTO sync_log (company_id,poste_id,table_name,action,synced_at) VALUES (?,?,?,?,?)',
      [companyId, posteId, 'all', JSON.stringify(pushed), now]);

    // ── 2. PULL : données serveur → poste ──
    const since = req.body.lastSync || '1970-01-01T00:00:00.000Z';

    const pullMovements = dbAll('SELECT * FROM movements WHERE company_id=? AND created_at>?', [companyId, since]);
    const pullOrders    = dbAll('SELECT * FROM orders WHERE company_id=? AND created_at>?', [companyId, since]);
    const pullInvoices  = dbAll('SELECT * FROM invoices WHERE company_id=? AND created_at>?', [companyId, since]);
    const pullReceipts  = dbAll('SELECT * FROM receipts WHERE company_id=? AND created_at>?', [companyId, since]);
    const pullProducts  = dbAll('SELECT * FROM products WHERE company_id=?', [companyId]);

    // Enrichir les commandes avec leurs articles
    for (const o of pullOrders) {
      o.items = dbAll('SELECT * FROM order_items WHERE order_id=?', [o.id]);
    }
    for (const inv of pullInvoices) {
      inv.items = dbAll('SELECT * FROM invoice_items WHERE invoice_id=?', [inv.id]);
    }

    return res.json({
      ok: true,
      pushed,
      pull: {
        movements: pullMovements,
        orders: pullOrders,
        invoices: pullInvoices,
        receipts: pullReceipts,
        products: pullProducts,
        serverTime: now,
      }
    });
  } catch(e) {
    console.error('[SYNC]', e);
    return res.json({ ok: false, error: e.message });
  }
});

// ── STATS ADMIN (vue globale) ─────────────────────────────────
app.get('/api/stats/:companyId', (req, res) => {
  try {
    const cid = parseInt(req.params.companyId);
    const totalProds  = dbGet('SELECT COUNT(*) as n FROM products WHERE company_id=?', [cid]);
    const lowStock    = dbGet('SELECT COUNT(*) as n FROM products WHERE company_id=? AND qty<=min_qty AND min_qty>0', [cid]);
    const outOfStock  = dbGet('SELECT COUNT(*) as n FROM products WHERE company_id=? AND qty=0', [cid]);
    const totalOrders = dbGet('SELECT COUNT(*) as n FROM orders WHERE company_id=?', [cid]);
    const pendingOrds = dbGet("SELECT COUNT(*) as n FROM orders WHERE company_id=? AND status='pending'", [cid]);
    const revenue     = dbGet("SELECT COALESCE(SUM(total),0) as v FROM orders WHERE company_id=? AND status='delivered'", [cid]);
    const stockVal    = dbGet('SELECT COALESCE(SUM(qty*price),0) as v FROM products WHERE company_id=?', [cid]);
    const warehouses  = dbGet('SELECT COUNT(*) as n FROM warehouses WHERE company_id=?', [cid]);
    const invoiceUnpaid = dbGet("SELECT COUNT(*) as n, COALESCE(SUM(total-paid),0) as v FROM invoices WHERE company_id=? AND status!='paid'", [cid]);

    // Stats par dépôt
    const byWarehouse = dbAll(`
      SELECT w.name as depot, w.id,
        COUNT(DISTINCT p.id) as produits,
        COALESCE(SUM(p.qty*p.price),0) as valeur,
        COUNT(DISTINCT o.id) as commandes
      FROM warehouses w
      LEFT JOIN products p ON p.warehouse_id=w.id AND p.company_id=?
      LEFT JOIN orders o ON o.warehouse_id=w.id AND o.company_id=?
      WHERE w.company_id=?
      GROUP BY w.id ORDER BY w.name`, [cid, cid, cid]);

    // Dernière sync par poste
    const lastSyncs = dbAll(`
      SELECT poste_id, MAX(synced_at) as derniere_sync, action
      FROM sync_log WHERE company_id=?
      GROUP BY poste_id ORDER BY derniere_sync DESC`, [cid]);

    return res.json({
      ok: true,
      stats: {
        totalProds: totalProds.n, lowStock: lowStock.n, outOfStock: outOfStock.n,
        totalOrders: totalOrders.n, pendingOrds: pendingOrds.n,
        revenue: revenue.v, stockVal: stockVal.v, warehouses: warehouses.n,
        invoiceUnpaid: invoiceUnpaid.n, invoiceUnpaidAmt: invoiceUnpaid.v,
        byWarehouse, lastSyncs,
      }
    });
  } catch(e) { return res.json({ ok: false, error: e.message }); }
});

// ── DONNÉES PAR DÉPÔT (admin) ─────────────────────────────────
app.get('/api/warehouse/:companyId/:warehouseId/data', (req, res) => {
  try {
    const cid = parseInt(req.params.companyId);
    const wid = parseInt(req.params.warehouseId);
    const products  = dbAll('SELECT * FROM products WHERE company_id=? AND warehouse_id=? ORDER BY name', [cid, wid]);
    const movements = dbAll('SELECT * FROM movements WHERE company_id=? AND warehouse_id=? ORDER BY id DESC LIMIT 50', [cid, wid]);
    const orders    = dbAll('SELECT * FROM orders WHERE company_id=? AND warehouse_id=? ORDER BY id DESC', [cid, wid]);
    const wh        = dbGet('SELECT * FROM warehouses WHERE id=? AND company_id=?', [wid, cid]);
    return res.json({ ok: true, warehouse: wh, products, movements, orders });
  } catch(e) { return res.json({ ok: false, error: e.message }); }
});

// ── SETTINGS ─────────────────────────────────────────────────
app.get('/api/settings/:companyId', (req, res) => {
  try {
    const rows = dbAll('SELECT key,value FROM settings WHERE company_id=?', [parseInt(req.params.companyId)]);
    const s = {}; for(const r of rows) s[r.key]=r.value;
    return res.json({ ok: true, settings: s });
  } catch(e) { return res.json({ ok: false, error: e.message }); }
});
app.post('/api/settings/:companyId', (req, res) => {
  try {
    const cid = parseInt(req.params.companyId);
    for(const [key,value] of Object.entries(req.body.settings||{})) {
      dbRun('INSERT INTO settings (company_id,key,value) VALUES (?,?,?) ON CONFLICT(company_id,key) DO UPDATE SET value=excluded.value',
        [cid, key, value||'']);
    }
    return res.json({ ok: true });
  } catch(e) { return res.json({ ok: false, error: e.message }); }
});

// ── DÉMARRAGE ─────────────────────────────────────────────────
initSchema();
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`[MonStock] Serveur démarré sur port ${PORT}`));
