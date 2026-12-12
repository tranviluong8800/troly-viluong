import 'dotenv/config';
import express from 'express';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import { createServer as createViteServer } from 'vite';

const PORT = 3000;

async function startServer() {
  const app = express();
  app.use(express.json());

  // Lightweight network connectivity check
  app.get('/api/ping', (_req, res) => {
    res.json({ ok: true, ts: Date.now() });
  });

  // Real YouTube search endpoint -> returns embeddable videoId & title
  app.get('/api/youtube-search', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) {
      return res.status(400).json({ error: 'Missing query' });
    }

    try {
      const ytRes = await fetch(
        `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
            'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
          },
        },
      );
      const html = await ytRes.text();
      const ids = [...new Set([...html.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)].map((m) => m[1]))].slice(0, 6);

      for (const id of ids) {
        try {
          const oe = await fetch(
            `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${id}&format=json`,
          );
          if (oe.ok) {
            const info = (await oe.json()) as { title?: string; author_name?: string };
            return res.json({
              videoId: id,
              title: info.title || q,
              author: info.author_name || 'YouTube',
              candidates: ids,
            });
          }
        } catch {
          // Try next candidate
        }
      }

      if (ids.length > 0) {
        return res.json({ videoId: ids[0], title: q, author: 'YouTube', candidates: ids });
      }
      return res.status(404).json({ error: 'No video found' });
    } catch (err) {
      return res.status(500).json({ error: String(err) });
    }
  });

  // Unified Multi-Provider AI chat proxy (11 providers + custom endpoint)
  app.post('/api/ai-proxy', async (req, res) => {
    const { provider = 'gemini', apiKey, prompt, customUrl, model } = req.body as {
      provider?: string;
      apiKey?: string;
      prompt?: string;
      customUrl?: string;
      model?: string;
    };
    if (!prompt) return res.status(400).json({ error: 'Missing prompt' });

    const trimmedKey = (apiKey && apiKey.trim()) || '';
    const effectiveKey = trimmedKey || (provider === 'gemini' ? process.env.GEMINI_API_KEY || '' : '');
    if (!effectiveKey || effectiveKey === 'MY_GEMINI_API_KEY') {
      return res.status(401).json({ error: `Chưa cấu hình API Key cho ${provider}` });
    }

    const systemPrompt =
      'Bạn là trợ lý giọng nói tiếng Việt thân thiện cho anh Lương. Trả lời ngắn gọn, tự nhiên để đọc thành tiếng. Chỉ là trợ lý cá nhân (tuyệt đối không tự ý nhắc tới tạo đơn/chốt đơn bán hàng, và không xuất chữ giữ chỗ như "[số phút]").';

    try {
      if (provider === 'gemini') {
        const ai = new GoogleGenAI({
          apiKey: effectiveKey,
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        });
        const targetModel = (model || '').trim() || 'gemini-3.1-flash-lite';
        let replyText = '';
        try {
          const r = await ai.models.generateContent({
            model: targetModel,
            contents: `${systemPrompt}\nCâu hỏi: ${prompt}`,
          });
          replyText = r.text || '';
        } catch (primaryErr: any) {
          const st = primaryErr?.status || primaryErr?.code;
          if (st === 429 || st === 401 || st === 403 || st === 402 || st === 400) {
            throw primaryErr;
          }
          const r = await ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: `${systemPrompt}\nCâu hỏi: ${prompt}`,
          });
          replyText = r.text || '';
        }
        return res.json({ reply: replyText, provider });
      }

      if (provider === 'anthropic') {
        const resp = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': effectiveKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: (model || '').trim() || 'claude-3-5-haiku-latest',
            max_tokens: 512,
            system: systemPrompt,
            messages: [{ role: 'user', content: prompt }],
          }),
        });
        const data = (await resp.json().catch(() => ({}))) as any;
        if (!resp.ok) {
          return res.status(resp.status).json({ error: data?.error?.message || `Anthropic HTTP ${resp.status}` });
        }
        const reply = data?.content?.[0]?.text || '';
        return res.json({ reply, provider });
      }

      if (provider === 'cohere') {
        const resp = await fetch('https://api.cohere.com/v2/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${effectiveKey}`,
          },
          body: JSON.stringify({
            model: (model || '').trim() || 'command-r-08-2024',
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: prompt },
            ],
          }),
        });
        const data = (await resp.json().catch(() => ({}))) as any;
        if (!resp.ok) {
          return res.status(resp.status).json({ error: data?.message || `Cohere HTTP ${resp.status}` });
        }
        const reply = data?.message?.content?.[0]?.text || data?.text || '';
        return res.json({ reply, provider });
      }

      // OpenAI-compatible endpoints
      const openAiEndpoints: Record<string, { url: string; defaultModel: string }> = {
        openai: { url: 'https://api.openai.com/v1/chat/completions', defaultModel: 'gpt-4o-mini' },
        groq: { url: 'https://api.groq.com/openai/v1/chat/completions', defaultModel: 'llama-3.3-70b-versatile' },
        openrouter: { url: 'https://openrouter.ai/api/v1/chat/completions', defaultModel: 'meta-llama/llama-3.2-3b-instruct:free' },
        deepseek: { url: 'https://api.deepseek.com/chat/completions', defaultModel: 'deepseek-chat' },
        mistral: { url: 'https://api.mistral.ai/v1/chat/completions', defaultModel: 'mistral-small-latest' },
        together: { url: 'https://api.together.xyz/v1/chat/completions', defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
        huggingface: { url: 'https://router.huggingface.co/v1/chat/completions', defaultModel: 'Qwen/Qwen2.5-7B-Instruct' },
      };

      let targetUrl = openAiEndpoints[provider]?.url || '';
      let targetModel = (model || '').trim() || openAiEndpoints[provider]?.defaultModel || 'gpt-4o-mini';

      if (provider === 'custom') {
        const cleanedCustom = (customUrl || '').trim();
        if (!/^https?:\/\//i.test(cleanedCustom)) {
          return res.status(400).json({ error: 'Custom Endpoint URL không hợp lệ' });
        }
        targetUrl = cleanedCustom;
      }

      if (!targetUrl) {
        return res.status(400).json({ error: `Provider chưa hỗ trợ: ${provider}` });
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${effectiveKey}`,
      };
      if (provider === 'openrouter') {
        headers['HTTP-Referer'] = 'https://trolyliquid3d.app';
        headers['X-Title'] = 'Tro Ly Liquid 3D';
      }

      const resp = await fetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: targetModel,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          temperature: 0.7,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as any;
      if (!resp.ok) {
        return res.status(resp.status).json({ error: data?.error?.message || `HTTP ${resp.status}` });
      }
      const reply = data?.choices?.[0]?.message?.content || '';
      return res.json({ reply, provider });
    } catch (e: any) {
      const status = e?.status || 500;
      return res.status(status).json({ error: String(e?.message || e) });
    }
  });

  // Real API key validator for Multi-Provider 7-Slot Kho Key
  app.post('/api/check-key', async (req, res) => {
    const { provider, apiKey, customUrl } = req.body as {
      provider?: string;
      apiKey?: string;
      customUrl?: string;
    };
    const cleanKey = (apiKey || '').trim();
    if (!cleanKey) {
      return res.status(400).json({ ok: false, message: 'Chưa nhập Key' });
    }

    try {
      let resp: globalThis.Response;
      switch (provider) {
        case 'gemini':
          resp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cleanKey)}`,
          );
          break;
        case 'openai':
          resp = await fetch('https://api.openai.com/v1/models', {
            headers: { Authorization: `Bearer ${cleanKey}` },
          });
          break;
        case 'deepseek':
          resp = await fetch('https://api.deepseek.com/models', {
            headers: { Authorization: `Bearer ${cleanKey}` },
          });
          break;
        case 'anthropic':
          resp = await fetch('https://api.anthropic.com/v1/models', {
            headers: {
              'x-api-key': cleanKey,
              'anthropic-version': '2023-06-01',
            },
          });
          break;
        case 'groq':
          resp = await fetch('https://api.groq.com/openai/v1/models', {
            headers: { Authorization: `Bearer ${cleanKey}` },
          });
          break;
        case 'openrouter':
          resp = await fetch('https://openrouter.ai/api/v1/auth/key', {
            headers: { Authorization: `Bearer ${cleanKey}` },
          });
          break;
        case 'huggingface':
          resp = await fetch('https://huggingface.co/api/whoami-v2', {
            headers: { Authorization: `Bearer ${cleanKey}` },
          });
          break;
        case 'cohere':
          resp = await fetch('https://api.cohere.com/v1/models', {
            headers: { Authorization: `Bearer ${cleanKey}` },
          });
          break;
        case 'mistral':
          resp = await fetch('https://api.mistral.ai/v1/models', {
            headers: { Authorization: `Bearer ${cleanKey}` },
          });
          break;
        case 'together':
          resp = await fetch('https://api.together.xyz/v1/models', {
            headers: { Authorization: `Bearer ${cleanKey}` },
          });
          break;
        case 'custom': {
          const cleaned = (customUrl || '').trim();
          if (!/^https?:\/\//i.test(cleaned)) {
            return res.status(400).json({ ok: false, message: 'Custom URL không hợp lệ' });
          }
          const modelsUrl = cleaned.replace(/\/chat\/completions\/?$/i, '/models');
          resp = await fetch(modelsUrl, {
            headers: { Authorization: `Bearer ${cleanKey}` },
          });
          break;
        }
        default:
          return res.status(400).json({ ok: false, message: 'Provider không hợp lệ' });
      }

      if (resp.ok) {
        return res.json({ ok: true, status: resp.status, message: '✅ Key dùng được' });
      }
      if (resp.status === 429 || resp.status === 402) {
        return res.json({ ok: false, status: resp.status, message: '🟡 Key đang hết hạn mức (429/402)' });
      }
      return res.json({ ok: false, status: resp.status, message: '❌ Key sai / hết hạn' });
    } catch {
      return res.json({ ok: false, message: '❌ Lỗi kết nối khi kiểm tra Key' });
    }
  });

  // Layer 2 TTS Audio proxy via Google Translate TTS (Vietnamese MP3)
  app.get('/api/tts-audio', async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 200);
    if (!q) return res.status(400).send('Missing text');
    try {
      const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(q)}&tl=vi&client=tw-ob`;
      const upstream = await fetch(ttsUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36',
          Referer: 'https://translate.google.com/',
        },
      });
      if (!upstream.ok) {
        return res.status(upstream.status).send('TTS upstream error');
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(buf);
    } catch (e) {
      return res.status(500).send(String(e));
    }
  });

  // Direct real ZIP source archive download endpoint (excluded from dist/ and APK assets)
  const serveSourceZip = async (req: express.Request, res: express.Response) => {
    const zipPath = path.resolve('TroLyLiquid3D-Android-Source.zip');
    try {
      const fs = await import('fs');
      if (!fs.existsSync(zipPath)) {
        return res.status(404).json({ error: 'Chưa tìm thấy file TroLyLiquid3D-Android-Source.zip' });
      }
      if (req.query.format === 'base64') {
        const buf = fs.readFileSync(zipPath);
        return res.json({
          filename: 'TroLyLiquid3D-Android-Source.zip',
          size: buf.length,
          base64: buf.toString('base64'),
        });
      }
      const stat = fs.statSync(zipPath);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Content-Disposition', 'attachment; filename="TroLyLiquid3D-Android-Source.zip"');
      res.setHeader('Cache-Control', 'no-store');
      const stream = fs.createReadStream(zipPath);
      return stream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        return res.status(500).json({ error: String(err) });
      }
    }
  };
  app.get('/TroLyLiquid3D-Android-Source.zip', serveSourceZip);
  app.get('/api/download-source-zip', serveSourceZip);

  // Direct push of all 58 Android/Flutter/Web source files to user's GitHub repo (mobile workaround when WebView blocks local .zip save)
  app.post('/api/push-to-github', async (req, res) => {
    const { token, repoName = 'troly-liquid-3d', branch = 'main' } = req.body as {
      token?: string;
      repoName?: string;
      branch?: string;
    };
    const cleanToken = (token || '').trim();
    const cleanRepo = repoName.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
    if (!cleanToken) {
      return res.status(400).json({ ok: false, error: 'Thiếu GitHub Personal Access Token' });
    }
    if (!cleanRepo) {
      return res.status(400).json({ ok: false, error: 'Tên repository không hợp lệ' });
    }

    const ghHeaders = {
      Authorization: `Bearer ${cleanToken}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'TroLy-Liquid-3D-Exporter',
      'X-GitHub-Api-Version': '2022-11-28',
    };

    try {
      const userRes = await fetch('https://api.github.com/user', { headers: ghHeaders });
      if (!userRes.ok) {
        return res.status(401).json({ ok: false, error: 'GitHub Token không hợp lệ hoặc thiếu quyền repo' });
      }
      const userData = (await userRes.json()) as { login?: string };
      const owner = userData.login || '';
      if (!owner) {
        return res.status(401).json({ ok: false, error: 'Không lấy được tên tài khoản GitHub' });
      }

      // Ensure repository exists (create with auto_init if missing) and detect real default_branch
      let targetBranch = branch;
      const checkRepo = await fetch(`https://api.github.com/repos/${owner}/${cleanRepo}`, { headers: ghHeaders });
      if (checkRepo.status === 404) {
        const createRes = await fetch('https://api.github.com/user/repos', {
          method: 'POST',
          headers: { ...ghHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: cleanRepo,
            private: false,
            auto_init: true,
            description: 'Trợ Lý Liquid 3D - Capacitor & Kotlin/Java Android APK',
          }),
        });
        if (!createRes.ok) {
          const errData = (await createRes.json().catch(() => ({}))) as { message?: string };
          return res.status(createRes.status).json({
            ok: false,
            error: errData.message || 'Không tạo được repo trên GitHub (cần quyền repo + workflow)',
          });
        }
        const createdJson = (await createRes.json().catch(() => ({}))) as { default_branch?: string };
        targetBranch = createdJson.default_branch || 'main';
        await new Promise((r) => setTimeout(r, 1200));
      } else if (checkRepo.ok) {
        const repoInfo = (await checkRepo.json().catch(() => ({}))) as { default_branch?: string };
        if (repoInfo.default_branch) {
          targetBranch = repoInfo.default_branch;
        }
      }

      // Collect clean Capacitor Android project files (never commit secrets or build caches)
      const fs = await import('fs');
      const excludeDirs = new Set([
        'node_modules', 'dist', '.git', '.gradle', 'build', '.dart_tool', '.aistudio', 'public',
      ]);
      const excludeFiles = new Set(['.env', 'firebase-applet-config.json']);
      const includeTop = [
        'android', 'src', '.github', 'capacitor.config.ts',
        'package.json', 'index.html', 'server.ts',
        'tsconfig.json', 'vite.config.ts', 'metadata.json', '.env.example', '.gitignore',
      ];
      const filesToPush: { path: string; contentB64: string }[] = [];
      const walk = (entry: string) => {
        if (!fs.existsSync(entry)) return;
        const st = fs.statSync(entry);
        const baseName = path.basename(entry);
        if (st.isFile()) {
          if (!entry.endsWith('.zip') && !excludeFiles.has(baseName)) {
            filesToPush.push({
              path: entry.replace(/\\/g, '/'),
              contentB64: fs.readFileSync(entry).toString('base64'),
            });
          }
          return;
        }
        for (const child of fs.readdirSync(entry)) {
          if (excludeDirs.has(child)) continue;
          walk(path.join(entry, child));
        }
      };
      for (const top of includeTop) {
        walk(top);
      }

      // Create Git blobs in controlled batches of 6
      const treeEntries: { path: string; mode: string; type: string; sha: string }[] = [];
      for (let i = 0; i < filesToPush.length; i += 6) {
        const chunk = filesToPush.slice(i, i + 6);
        const uploaded = await Promise.all(
          chunk.map(async (f) => {
            const blobRes = await fetch(`https://api.github.com/repos/${owner}/${cleanRepo}/git/blobs`, {
              method: 'POST',
              headers: { ...ghHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({ content: f.contentB64, encoding: 'base64' }),
            });
            if (!blobRes.ok) {
              throw new Error(`Upload blob failed for ${f.path}`);
            }
            const blobJson = (await blobRes.json()) as { sha: string };
            return {
              path: f.path,
              mode: f.path === 'android/gradlew' ? '100755' : '100644',
              type: 'blob',
              sha: blobJson.sha,
            };
          }),
        );
        treeEntries.push(...uploaded);
      }

      // Get current branch ref if present
      let parentCommitSha: string | undefined;
      const refRes = await fetch(`https://api.github.com/repos/${owner}/${cleanRepo}/git/ref/heads/${targetBranch}`, {
        headers: ghHeaders,
      });
      if (refRes.ok) {
        const refJson = (await refRes.json()) as { object?: { sha?: string } };
        parentCommitSha = refJson.object?.sha;
      }

      const treeRes = await fetch(`https://api.github.com/repos/${owner}/${cleanRepo}/git/trees`, {
        method: 'POST',
        headers: { ...ghHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tree: treeEntries }),
      });
      if (!treeRes.ok) {
        throw new Error('Không tạo được Git tree');
      }
      const treeJson = (await treeRes.json()) as { sha: string };

      const commitRes = await fetch(`https://api.github.com/repos/${owner}/${cleanRepo}/git/commits`, {
        method: 'POST',
        headers: { ...ghHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Export TroLy Liquid 3D Android APK source + GitHub Actions workflow',
          tree: treeJson.sha,
          parents: parentCommitSha ? [parentCommitSha] : [],
        }),
      });
      if (!commitRes.ok) {
        throw new Error('Không tạo được commit');
      }
      const commitJson = (await commitRes.json()) as { sha: string };

      const updateRefRes = await fetch(
        parentCommitSha
          ? `https://api.github.com/repos/${owner}/${cleanRepo}/git/refs/heads/${targetBranch}`
          : `https://api.github.com/repos/${owner}/${cleanRepo}/git/refs`,
        {
          method: parentCommitSha ? 'PATCH' : 'POST',
          headers: { ...ghHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify(
            parentCommitSha
              ? { sha: commitJson.sha, force: true }
              : { ref: `refs/heads/${targetBranch}`, sha: commitJson.sha },
          ),
        },
      );
      if (!updateRefRes.ok) {
        throw new Error('Không cập nhật được branch GitHub');
      }

      return res.json({
        ok: true,
        filesCount: filesToPush.length,
        branch: targetBranch,
        repoUrl: `https://github.com/${owner}/${cleanRepo}`,
        actionsUrl: `https://github.com/${owner}/${cleanRepo}/actions`,
      });
    } catch (e: any) {
      return res.status(500).json({ ok: false, error: String(e?.message || e) });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve('dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve('dist', 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TroLy Liquid 3D server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
