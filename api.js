/**
 * api.js — Conversa com o servidor (Apps Script).
 *
 * O token de sessão fica no sessionStorage: some ao fechar o navegador ou o
 * app, e nunca vai na URL. Cada gravação leva uma chave "idem" própria, então
 * um clique repetido ou um reenvio após falha de rede não grava duas vezes.
 */
import { CONFIG } from './config.js';

const CHAVE = 'cap.sessao';
export const sessao = { token: null, usuario: null, expiraEm: null };

export function carregarSessao() {
  try {
    const s = JSON.parse(sessionStorage.getItem(CHAVE) || 'null');
    if (s && s.token) Object.assign(sessao, s);
  } catch (e) { /* armazenamento indisponível: entra de novo */ }
  return !!sessao.token;
}
export function salvarSessao() {
  try { sessionStorage.setItem(CHAVE, JSON.stringify(sessao)); } catch (e) { /* segue só em memória */ }
}
export function limparSessao() {
  sessao.token = null; sessao.usuario = null; sessao.expiraEm = null;
  try { sessionStorage.removeItem(CHAVE); } catch (e) { /* nada a fazer */ }
}

export class ErroApi extends Error {
  constructor(codigo, mensagem) { super(mensagem); this.codigo = codigo; }
}

let aoPerderSessao = () => {};
export function quandoPerderSessao(fn) { aoPerderSessao = fn; }

const novaChave = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2) + 'abcdefgh');

/** Ações que podem levar mais tempo no servidor (importações, lotes, relatórios grandes). */
const PESADAS = /^(extratos\.(importar|desfazerImportacao|classificarLote|excluirMovimentos)|contas\.(importar|importarHolerites|aprovarLote|confirmarPagamentoLote|enviarBancoLote)|vendas\.importar|relatorios\.|anexos\.|saldos\.conferir)/;

const ouvintes = {};
/** Avisa quando chega uma resposta de certa ação (ex.: os números do menu vêm junto com contas.listar). */
export function aoReceber(acao, fn) { (ouvintes[acao] = ouvintes[acao] || []).push(fn); }

/** Chama uma ação do servidor. Retorna `dados` ou lança ErroApi. */
export async function api(acao, dados = {}, opcoes = {}) {
  const corpo = { acao, dados, idem: opcoes.idem || novaChave() };
  if (sessao.token) corpo.token = sessao.token;
  let resposta;
  // O Google às vezes recusa uma chamada sem nem rodar o sistema (aparece como "Falha · 0 s" nas Execuções).
  // Tenta até 4 vezes, esperando 1, 2 e 4 s, com a MESMA chave idem: uma gravação nunca entra em dobro.
  // Às vezes a chamada também fica "pendurada" (nem responde, nem dá erro) e a tela ficava em "Aguarde…" para sempre.
  // Agora cada tentativa tem um tempo máximo; passou dele, desiste daquela e tenta de novo.
  const esperas = [1000, 2000, 4000];
  const tempoMax = opcoes.tempoMax || (PESADAS.test(acao) ? 150000 : 35000);
  let semRede = false;
  let estourou = false;
  for (let tentativa = 0; ; tentativa++) {
    const controle = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const relogio = controle ? setTimeout(() => controle.abort(), tempoMax) : null;
    try {
      const r = await fetch(CONFIG.API_URL, {
        method: 'POST', redirect: 'follow', cache: 'no-store',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(corpo),
        signal: controle ? controle.signal : undefined,
      });
      semRede = false;
      resposta = await r.json();
      break;
    } catch (e) {
      semRede = typeof navigator !== 'undefined' && navigator.onLine === false;
      estourou = !!(e && e.name === 'AbortError');
      // Ação pesada que estourou o tempo: não repete (ela pode estar terminando no servidor).
      if (tentativa >= esperas.length || (estourou && PESADAS.test(acao))) {
        throw new ErroApi('SEM_CONEXAO', semRede
          ? 'Este aparelho está sem internet. Confira a conexão e tente de novo.'
          : estourou
            ? 'O servidor demorou demais para responder (internet lenta ou Google instável). Atualize a tela e confira se o que você fez já aparece antes de repetir.'
            : 'O servidor do Google não respondeu agora. Tente de novo em instantes (o que você enviou não foi gravado em dobro).');
      }
      await new Promise((ok) => setTimeout(ok, esperas[tentativa] + Math.random() * 400));
    } finally {
      if (relogio) clearTimeout(relogio);
    }
  }
  // Sistema ocupado (outra pessoa gravando um lote): espera e tenta de novo, com a MESMA chave idem (não grava duas vezes).
  if (resposta && !resposta.ok && resposta.erro && resposta.erro.codigo === 'OCUPADO' && (opcoes.tentativasOcupado || 0) < 3) {
    await new Promise((ok) => setTimeout(ok, 2500 + Math.random() * 2000));
    return api(acao, dados, Object.assign({}, opcoes, { idem: corpo.idem, tentativasOcupado: (opcoes.tentativasOcupado || 0) + 1 }));
  }
  if (resposta && resposta.ok) {
    (ouvintes[acao] || []).forEach((fn) => { try { fn(resposta.dados); } catch (e) { /* só ajuda visual */ } });
    return resposta.dados;
  }
  const erro = (resposta && resposta.erro) || { codigo: 'ERRO', mensagem: 'Resposta inesperada do servidor.' };
  if (erro.codigo === 'NAO_AUTENTICADO' && acao !== 'auth.login') aoPerderSessao(erro.mensagem);
  throw new ErroApi(erro.codigo, erro.mensagem);
}
