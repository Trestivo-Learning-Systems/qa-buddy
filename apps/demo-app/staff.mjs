// Standalone local fixture. All accounts and data are synthetic.
import { randomUUID } from 'node:crypto';
const sessions = new Map();
export function staff(req, res) {
  const cookie = req.headers.cookie?.match(/(?:^|; )staff=([a-f0-9-]+)/)?.[1];
  const current = sessions.get(cookie);
  const role = current?.until > Date.now() ? current.role : null;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'POST') {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      if (body.length < 2048) body += chunk;
    });
    req.on('end', () => {
      const params = new URLSearchParams(body);
      const user = params.get('user');
      if (role === 'pending' && params.get('demoApproval') === 'yes') {
        current.role = 'operator';
      } else if (['manager', 'reader', 'operator'].includes(user) && params.get('pin') === 'coffee') {
        const key = randomUUID();
        for (const [id, session] of sessions) if (session.until < Date.now()) sessions.delete(id);
        sessions.set(key, { role: user === 'operator' ? 'pending' : user, until: Date.now() + 3600000 });
        res.setHeader(
          'Set-Cookie',
          'staff=' + key + '; HttpOnly; Path=/staff; SameSite=Strict; Max-Age=3600',
        );
      } else sessions.delete(cookie);
      res.writeHead(303, { Location: '/staff' });
      res.end();
    });
    return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Coffee staff · Local demo</title><style>
  body{font:16px/1.55 system-ui;background:#eff6f6;color:#143542;margin:8vh auto;max-width:420px;padding:16px}
  main{background:white;border:1px solid #c3dbdc;border-radius:18px;padding:24px}
  small{letter-spacing:.12em;color:#116a63;font-weight:700}h1{line-height:1.2;font-size:26px}
  input,button{font:inherit;display:block;border:1px solid #97afb2;border-radius:8px;padding:10px;width:100%;box-sizing:border-box;margin:5px 0 16px}
  button{background:#115855;color:white;cursor:pointer}form{margin:0}
  </style><main><small>PACK COFFEE · DEMO</small>${
    role === 'pending'
      ? '<h1>Approve sign-in</h1><p>This local exercise simulates a push notification. No message was sent.</p><form method="post"><button name="demoApproval" value="yes">Approve demo sign-in</button></form>'
      : role
        ? `<h1>Staff workspace</h1><p>${role === 'manager' ? 'Manager account' : role === 'operator' ? 'Operator account' : 'Reader account'}</p>
  <p>Daily orders · 24</p>${role === 'manager' ? '<button onclick="this.textContent=\'Team roster\'">Manage team</button>' : ''}
  <form method="post"><button>Sign out</button></form>`
        : `<h1>Staff sign-in</h1><p>Use <b>manager</b> or <b>reader</b> with the demo password <b>coffee</b>.</p>
  <form method="post"><label>Account<input name="user" required></label><label>Password<input type="password" name="pin" required></label><button>Sign in</button></form>`
  }</main></html>`);
}
