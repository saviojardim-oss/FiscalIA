import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.1/firebase-app.js";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.13.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  setDoc,
  getDoc,
  addDoc,
  collection,
  query,
  orderBy,
  limit,
  getDocs,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.13.1/firebase-firestore.js";

// Configuração do projeto FiscalIA (fiscalia-be80d)
const firebaseConfig = {
  apiKey: "AIzaSyCWtbmNLFk2k5so5WYLOvVyEt76NEB6WIE",
  authDomain: "fiscalia-be80d.firebaseapp.com",
  projectId: "fiscalia-be80d",
  storageBucket: "fiscalia-be80d.firebasestorage.app",
  messagingSenderId: "283458598196",
  appId: "1:283458598196:web:2208ef0ac7224cc0682161",
  measurementId: "G-X9NBLDZ0C6"
};

const EMAILJS_CONFIG = {
  enabled: false,
  publicKey: "",
  serviceId: "",
  templateId: ""
};

const ARQUIVO_LEIS = "./legislacao_vv.json";
const ARQUIVOS_IMOVEIS = [
  "./imoveis_vv_parte1.json",
  "./imoveis_vv_parte2.json",
  "./imoveis_vv_parte3.json"
];
const GEMINI_KEY_STORAGE = "gefu_gemini_api_key";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

let usuarioAtual = null;
let perfilUsuario = null;
let baseLeis = [];
let baseImoveis = [];
let ultimosImoveisEncontrados = [];

const el = (id) => document.getElementById(id);

function normalizar(str) {
  return (str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

async function registrarLog(acao, detalhe = "") {
  if (!usuarioAtual || !perfilUsuario?.aprovado) return;
  try {
    await addDoc(collection(db, "logs_uso"), {
      uid: usuarioAtual.uid,
      email: usuarioAtual.email,
      nome: perfilUsuario.nome || "",
      matricula: perfilUsuario.matricula || "",
      acao,
      detalhe,
      criadoEm: serverTimestamp()
    });
  } catch (err) {
    console.warn("Falha ao gravar log:", err.message);
  }
}

async function notificarAdminPorEmail(dados) {
  if (!EMAILJS_CONFIG.enabled) return;
  try {
    await fetch("https://api.emailjs.com/api/v1.0/email/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lib_version: "4.4.1",
        user_id: EMAILJS_CONFIG.publicKey,
        service_id: EMAILJS_CONFIG.serviceId,
        template_id: EMAILJS_CONFIG.templateId,
        template_params: dados
      })
    });
  } catch (err) {
    console.warn("Aviso de e-mail falhou:", err.message);
  }
}

async function carregarBases() {
  const statusEl = el("bases-status");
  let info = [];

  try {
    const rLeis = await fetch(ARQUIVO_LEIS);
    if (rLeis.ok) {
      baseLeis = await rLeis.json();
      info.push(`Leis: ${baseLeis.length} itens`);
    } else {
      info.push("Leis: não carregada");
    }
  } catch {
    info.push("Leis: erro");
  }

  try {
    const respostas = await Promise.all(ARQUIVOS_IMOVEIS.map((arq) => fetch(arq)));
    if (respostas.every((r) => r.ok)) {
      const listas = await Promise.all(respostas.map((r) => r.json()));
      baseImoveis = listas.flat();
      info.push(`Imóveis: ${baseImoveis.length} registros`);
    } else {
      info.push("Imóveis: parte não carregada");
    }
  } catch {
    info.push("Imóveis: erro");
  }

  statusEl.textContent = info.join(" | ");
}

function buscarImoveis(rua, numero, bairro) {
  const rNorm = normalizar(rua);
  const nNorm = (numero || "").trim().toLowerCase();
  const bNorm = normalizar(bairro);

  if (!rNorm) return [];

  return baseImoveis
    .filter((im) => {
      const imRua = normalizar(im.l);
      const imNum = (im.n || "").trim().toLowerCase();
      const imBairro = normalizar(im.b);

      const okRua = imRua.includes(rNorm) || rNorm.includes(imRua);
      const okNum = !nNorm || imNum === nNorm;
      const okBairro = !bNorm || imBairro.includes(bNorm);
      return okRua && okNum && okBairro;
    })
    .slice(0, 25);
}

function renderImoveis(lista) {
  const box = el("resultado-imovel");
  if (!lista.length) {
    box.innerHTML = `<p class="muted">Nenhum imóvel encontrado para os filtros informados.</p>`;
    return;
  }

  box.innerHTML = lista
    .map((im) => {
      const prop = im.p || "Não informado no cadastro";
      const resp = im.resp || "Não informado no cadastro";
      return `
        <div class="article-item">
          <strong>${im.l || "—"}, nº ${im.n || "S/N"} — ${im.b || "—"}</strong>
          <div><strong>Proprietário:</strong> ${prop} | <strong>Responsável:</strong> ${resp}</div>
          <div class="meta">Inscrição: ${im.ins || "—"} | Quadra: ${im.q || "—"} | Lote: ${im.lt || "—"} | Matrícula: ${im.mat || "—"} | Compl.: ${im.c || "—"} | Área Terreno: ${im.at || "—"} m² | Área Edif.: ${im.ae || "—"} m²</div>
        </div>
      `;
    })
    .join("");
}

function buscarLeis(queryStr, limite = 8) {
  const termos = normalizar(queryStr)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);

  if (!termos.length) return [];

  return baseLeis
    .map((item) => {
      const alvo = normalizar(
        `${item.norma} ${item.dispositivo} ${item.titulo || ""} ${item.texto} ${(item.tags || []).join(" ")}`
      );
      let score = 0;
      for (const t of termos) {
        if (alvo.includes(t)) score += 1;
      }
      return { item, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limite)
    .map((x) => x.item);
}

function renderLeis(artigos) {
  const box = el("artigos-encontrados");
  if (!artigos.length) {
    box.innerHTML = `<p class="muted">Nenhum dispositivo correspondente encontrado na base carregada.</p>`;
    return;
  }
  box.innerHTML = artigos
    .map(
      (a) => `
      <div class="article-item">
        <strong>${a.norma} — ${a.dispositivo}</strong>
        <div>${a.texto}</div>
      </div>`
    )
    .join("");
}

async function chamarGemini(relato, chamado, tipoPeca, artigos, imoveis) {
  const apiKey = localStorage.getItem(GEMINI_KEY_STORAGE) || el("gemini-api-key").value.trim();
  if (!apiKey) {
    throw new Error("Configure e salve sua Gemini API Key no botão 'API Key'.");
  }

  const ctxLeis = artigos.length
    ? artigos.map((a, i) => `[LEI ${i + 1}] ${a.norma} | ${a.dispositivo}: ${a.texto}`).join("\n\n")
    : "NENHUM DISPOSITIVO LEGAL RECUPERADO.";

  const ctxImoveis = imoveis.length
    ? imoveis
        .map(
          (im, i) =>
            `[IMÓVEL ${i + 1}] Logradouro: ${im.l} | Nº: ${im.n} | Bairro: ${im.b} | Proprietário: ${im.p || "—"} | Responsável: ${im.resp || "—"} | Inscrição: ${im.ins || "—"} | Quadra/Lote: ${im.q || "—"}/${im.lt || "—"} | Complemento: ${im.c || "—"}`
        )
        .join("\n")
    : "NENHUM REGISTRO CADASTRAL DE IMÓVEL ENCONTRADO PARA ESTE ENDEREÇO.";

  const systemInstruction = `
Você é um assistente jurídico-operacional da SEMDU/GEFU (Vila Velha/ES).
REGRAS ESTRITAS:
1. Para normas, prazos, multas e competências, use EXCLUSIVAMENTE os trechos de [LEI] fornecidos. É proibido citar leis externas ou inventar artigos. Se não houver previsão legal nos trechos, diga explicitamente: "Não consta previsão expressa nos trechos recuperados da base normativa carregada."
2. Para identificação de proprietário, responsável, inscrição e dados do imóvel, use EXCLUSIVAMENTE os registros de [IMÓVEL] fornecidos. Se houver múltiplos cadastros no mesmo endereço/número (ex.: unidades, salas, lotes), liste-os com clareza sem inventar qual é o exato.
3. Redija a minuta solicitada ao final e assine como:
Sávio Jardim Peçanha
Fiscal de Atividades Urbanas - Obras (Matrícula 907951-3)
SEMDU / GEFU - Prefeitura Municipal de Vila Velha
`.trim();

  const prompt = `
Tipo de peça: ${tipoPeca}
Chamado / Referência: ${chamado || "Não informado"}
Relato: ${relato || "Consulta cadastral e normativa."}

DADOS CADASTRAIS DO IMÓVEL:
${ctxImoveis}

TRECHOS NORMATIVOS:
${ctxLeis}
`.trim();

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.1 }
    })
  });

  if (!resp.ok) {
    throw new Error(`Erro na API Gemini (${resp.status}): ${await resp.text()}`);
  }
  const data = await resp.json();
  return data?.candidates?.[0]?.content?.parts?.[0]?.text || "Sem resposta textual.";
}

// Alternância de abas de login/cadastro
el("tab-login").addEventListener("click", () => {
  el("tab-login").classList.add("active");
  el("tab-register").classList.remove("active");
  el("form-login").classList.remove("hidden");
  el("form-register").classList.add("hidden");
  el("auth-msg").classList.add("hidden");
});

el("tab-register").addEventListener("click", () => {
  el("tab-register").classList.add("active");
  el("tab-login").classList.remove("active");
  el("form-register").classList.remove("hidden");
  el("form-login").classList.add("hidden");
  el("auth-msg").classList.add("hidden");
});

el("form-register").addEventListener("submit", async (e) => {
  e.preventDefault();
  const nome = el("reg-nome").value.trim();
  const matricula = el("reg-matricula").value.trim();
  const email = el("reg-email").value.trim();
  const senha = el("reg-password").value;

  try {
    const cred = await createUserWithEmailAndPassword(auth, email, senha);
    await setDoc(doc(db, "usuarios", cred.user.uid), {
      nome,
      matricula,
      email,
      aprovado: false,
      role: "user",
      criadoEm: serverTimestamp()
    });
    await notificarAdminPorEmail({ nome, matricula, email });
    await signOut(auth);

    el("auth-msg").textContent = "Solicitação enviada. Aguarde a aprovação do administrador para acessar.";
    el("auth-msg").className = "msg ok";
    el("auth-msg").classList.remove("hidden");
    el("form-register").reset();
  } catch (err) {
    el("auth-msg").textContent = `Erro ao solicitar acesso: ${err.message}`;
    el("auth-msg").className = "msg error";
    el("auth-msg").classList.remove("hidden");
  }
});

el("form-login").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = el("login-email").value.trim();
  const senha = el("login-password").value;

  try {
    const cred = await signInWithEmailAndPassword(auth, email, senha);
    const snap = await getDoc(doc(db, "usuarios", cred.user.uid));
    const perfil = snap.exists() ? snap.data() : null;

    if (!perfil || perfil.aprovado !== true) {
      await signOut(auth);
      el("auth-msg").textContent = "Seu acesso ainda não foi aprovado pelo administrador.";
      el("auth-msg").className = "msg error";
      el("auth-msg").classList.remove("hidden");
      return;
    }

    usuarioAtual = cred.user;
    perfilUsuario = perfil;
    el("auth-msg").classList.add("hidden");
    el("auth-screen").classList.add("hidden");
    el("app-screen").classList.remove("hidden");
    el("user-info").textContent = `${perfil.nome || usuarioAtual.email} (${usuarioAtual.email})`;

    if (perfil.role === "admin") {
      el("btn-toggle-logs").classList.remove("hidden");
    }

    const savedKey = localStorage.getItem(GEMINI_KEY_STORAGE) || "";
    if (savedKey) el("gemini-api-key").value = savedKey;

    await registrarLog("login", "Acesso ao sistema");
    await carregarBases();
  } catch (err) {
    el("auth-msg").textContent = `Falha no login: ${err.message}`;
    el("auth-msg").className = "msg error";
    el("auth-msg").classList.remove("hidden");
  }
});

el("btn-logout").addEventListener("click", async () => {
  await registrarLog("logout", "Saída do sistema");
  await signOut(auth);
  location.reload();
});

el("btn-toggle-config").addEventListener("click", () => el("config-panel").classList.toggle("hidden"));

el("btn-save-key").addEventListener("click", () => {
  const k = el("gemini-api-key").value.trim();
  if (!k) return;
  localStorage.setItem(GEMINI_KEY_STORAGE, k);
  el("key-status").textContent = "Chave salva neste navegador.";
  el("key-status").classList.remove("hidden");
});

el("btn-toggle-logs").addEventListener("click", () => el("logs-panel").classList.toggle("hidden"));

el("btn-refresh-logs").addEventListener("click", async () => {
  const q = query(collection(db, "logs_uso"), orderBy("criadoEm", "desc"), limit(30));
  const snaps = await getDocs(q);
  const items = [];
  snaps.forEach((d) => {
    const x = d.data();
    const dt = x.criadoEm?.toDate ? x.criadoEm.toDate().toLocaleString("pt-BR") : "agora";
    items.push(`<div class="article-item"><strong>${dt}</strong> — ${x.email} | <code>${x.acao}</code> | ${x.detalhe || ""}</div>`);
  });
  el("logs-lista").innerHTML = items.join("") || `<p class="muted">Sem logs registrados.</p>`;
});

el("btn-buscar-imovel").addEventListener("click", async () => {
  const rua = el("busca-rua").value.trim();
  const numero = el("busca-numero").value.trim();
  const bairro = el("busca-bairro").value.trim();

  ultimosImoveisEncontrados = buscarImoveis(rua, numero, bairro);
  renderImoveis(ultimosImoveisEncontrados);
  await registrarLog("consulta_imovel", `Rua: ${rua} | Nº: ${numero || "*"} | Bairro: ${bairro || "*"} | Qtd: ${ultimosImoveisEncontrados.length}`);
});

el("btn-limpar-imovel").addEventListener("click", () => {
  el("busca-rua").value = "";
  el("busca-numero").value = "";
  el("busca-bairro").value = "";
  ultimosImoveisEncontrados = [];
  el("resultado-imovel").innerHTML = `<p class="muted">Informe o logradouro e o número para localizar o imóvel.</p>`;
});

el("btn-analisar").addEventListener("click", async () => {
  el("app-error").classList.add("hidden");
  const rua = el("busca-rua").value.trim();
  const numero = el("busca-numero").value.trim();
  const bairro = el("busca-bairro").value.trim();
  const relato = el("relato-campo").value.trim();
  const chamado = el("num-chamado").value.trim();
  const tipoPeca = el("tipo-peca").value;

  if (rua && !ultimosImoveisEncontrados.length) {
    ultimosImoveisEncontrados = buscarImoveis(rua, numero, bairro);
    renderImoveis(ultimosImoveisEncontrados);
  }

  if (!relato && !ultimosImoveisEncontrados.length) {
    el("app-error").textContent = "Informe um endereço ou descreva o relato da vistoria.";
    el("app-error").classList.remove("hidden");
    return;
  }

  const artigos = buscarLeis(`${chamado} ${relato}`, 8);
  renderLeis(artigos);
  el("resultado-ia").textContent = "Consultando base e gerando resposta...";

  try {
    const texto = await chamarGemini(relato, chamado, tipoPeca, artigos, ultimosImoveisEncontrados);
    el("resultado-ia").textContent = texto;
    await registrarLog("analise_ia", `Peça: ${tipoPeca} | Rua: ${rua || "-"} Nº ${numero || "-"} | Chamado: ${chamado || "-"}`);
  } catch (err) {
    el("resultado-ia").textContent = "Falha na consulta.";
    el("app-error").textContent = err.message;
    el("app-error").classList.remove("hidden");
  }
});

el("btn-limpar-tudo").addEventListener("click", () => {
  el("num-chamado").value = "";
  el("relato-campo").value = "";
  el("artigos-encontrados").innerHTML = `<p class="muted">Nenhum dispositivo consultado ainda.</p>`;
  el("resultado-ia").textContent = "Aguardando análise...";
  el("app-error").classList.add("hidden");
});

el("btn-copiar").addEventListener("click", async () => {
  await navigator.clipboard.writeText(el("resultado-ia").textContent);
});

onAuthStateChanged(auth, (user) => {
  if (!user) {
    usuarioAtual = null;
    perfilUsuario = null;
  }
});
