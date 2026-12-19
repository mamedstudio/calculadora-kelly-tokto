const cache = new Map();
const CACHE_TTL_MS = 1000 * 60 * 60 * 6;

function limparTexto(texto) {
  if (!texto || typeof texto !== "string") return "";
  return texto
    .replace(/#+\s*/g, " ")
    .replace(/\s*\|\s*/g, " · ")
    .replace(/[-]{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function resumirObservacao(texto, maxChars = 180) {
  const limpo = limparTexto(texto);
  if (limpo.length <= maxChars) return limpo;
  return `${limpo.slice(0, maxChars).trim()}…`;
}

function extrairTodosPrecosBRL(texto) {
  if (!texto || typeof texto !== "string") return [];

  const matches = [...texto.matchAll(/R\$\s*([\d.]+,\d{2})/gi)];
  return matches
    .map((m) => Number(m[1].replace(/\./g, "").replace(",", ".")))
    .filter((v) => !Number.isNaN(v) && v > 1);
}

function extrairPrecoBRL(texto) {
  const valores = extrairTodosPrecosBRL(texto);
  if (valores.length === 0) return null;

  if (valores.length >= 2) {
    const primeiro = valores[0];
    const segundo = valores[1];
    if (segundo < primeiro && segundo >= primeiro * 0.4) {
      return segundo;
    }
  }

  return valores[0];
}

function montarUnicaSugestao(resultados, itemEscolhido, precoEncontrado, termoPrincipal) {
  const termoLimpo = termoPrincipal.toLowerCase();

  for (const item of resultados) {
    if (item === itemEscolhido) continue;

    const titulo = limparTexto(item?.title || "");
    if (!titulo) continue;

    const combinado = `${titulo} ${item?.content || ""}`;
    const precosItem = extrairTodosPrecosBRL(combinado);
    const precoSugestao =
      precosItem.find((v) => Math.abs(v - precoEncontrado) > 0.05) ??
      precosItem[0] ??
      null;

    const tituloCurto = titulo.slice(0, 75).trim();
    if (tituloCurto.toLowerCase() === termoLimpo && !precoSugestao) continue;

    return [
      {
        titulo: tituloCurto,
        preco: precoSugestao !== null ? Number(precoSugestao.toFixed(2)) : null,
      },
    ];
  }

  return [];
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Método não permitido. Use POST." });
  }

  const tavilyKey = process.env.GEMINI_API_KEY;
  if (!tavilyKey) {
    return res.status(500).json({
      ok: false,
      error: "Variável GEMINI_API_KEY não encontrada no ambiente da Vercel.",
    });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const termo = String(body.produto || "").trim();

    if (!termo || termo.length < 3) {
      return res.status(400).json({ ok: false, error: "Informe o nome ou modelo do produto." });
    }

    const chaveCache = `ml:${termo.toLowerCase()}`;
    const itemCache = cache.get(chaveCache);
    if (itemCache && Date.now() - itemCache.timestamp < CACHE_TTL_MS) {
      return res.status(200).json({ ...itemCache.data, cached: true });
    }

    const resposta = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        api_key: tavilyKey,
        query: `${termo} site:mercadolivre.com.br preço R$`,
        search_depth: "basic",
        max_results: 5,
      }),
    });

    if (!resposta.ok) {
      const erroTexto = await resposta.text();
      return res.status(resposta.status).json({
        ok: false,
        error: erroTexto || "Falha ao consultar a Tavily.",
      });
    }

    const dados = await resposta.json();
    const resultados = Array.isArray(dados?.results) ? dados.results : [];

    let precoEncontrado = null;
    let itemEscolhido = null;

    for (const item of resultados) {
      const combinado = `${item.title || ""} ${item.content || ""}`;
      const preco = extrairPrecoBRL(combinado);
      if (preco !== null) {
        precoEncontrado = preco;
        itemEscolhido = item;
        break;
      }
    }

    const fontes = resultados.slice(0, 3).map((item) => ({
      titulo: limparTexto(item.title || ""),
      url: item.url || "",
    }));

    if (precoEncontrado === null) {
      return res.status(200).json({
        ok: false,
        termo,
        fontes,
        tambemCompraram: [],
        mensagem: "Não foi encontrado um valor em R$ explícito nos resultados da Tavily.",
      });
    }

    const tambemCompraram = montarUnicaSugestao(
      resultados,
      itemEscolhido,
      precoEncontrado,
      termo
    );

    const payload = {
      ok: true,
      termo,
      produtoEncontrado: limparTexto(itemEscolhido?.title || termo),
      precoMarketplace: Number(precoEncontrado.toFixed(2)),
      marketplace: itemEscolhido?.url || "Mercado Livre",
      observacao: resumirObservacao(itemEscolhido?.content || "", 180),
      tambemCompraram,
      fontes,
      cached: false,
    };

    cache.set(chaveCache, { timestamp: Date.now(), data: payload });
    return res.status(200).json(payload);
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Erro interno ao buscar preço na Tavily.",
    });
  }
}
