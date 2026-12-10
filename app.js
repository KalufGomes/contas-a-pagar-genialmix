/**
 * app.js — Entrada, login, estrutura da tela, menu por perfil e avisos.
 *
 * Esconder um item do menu é só conveniência: quem decide o que cada pessoa
 * pode ver ou fazer é o servidor, a cada chamada.
 */
import { CONFIG } from './config.js';
import { api, aoReceber, sessao, carregarSessao, salvarSessao, limparSessao, quandoPerderSessao, ErroApi } from './api.js';
import { h, limpar, icone, toast, dialogo, comBotao } from './ui.js';
import * as contas from './telas-contas.js';
import * as fin from './telas-financeiro.js';
import * as adm from './telas-admin.js';
import * as rel from './telas-relatorios.js';
import { telaImportar } from './telas-importacao.js';
import { telaConciliacao, telaHolerites } from './telas-conciliacao.js';
import { telaSaldos } from './telas-saldos.js';
import { telaRelatorios } from './telas-relatorios-extras.js';
import { ativarPush, situacaoPush } from './push.js';

/** Mostrada no rodapé: confirma que o aparelho está com as telas novas. */
const VERSAO_TELA = '0.13.2';

const raiz = document.getElementById('app');

/** Contexto compartilhado com as telas. */
export const app = {
  cad: { empresas: [], categorias: [], contasBancarias: [], grupos: [] },
  perfis: {},
  tem(...ps) { return ps.some((p) => Object.prototype.hasOwnProperty.call(this.perfis, p)); },
  empresa(id) { return this.cad.empresas.find((e) => e.id === id); },
  nomeEmpresa(id) { const e = this.empresa(id); return e ? e.nome : ''; },
  categoria(id) { return this.cad.categorias.find((c) => c.id === id); },
  /** Categorias que a empresa usa (pela marca da empresa; categoria sem marcas vale para todas). */
  categoriasDaEmpresa(empresaId, natureza) {
    const e = this.empresa(empresaId);
    const marca = e && e.marca;
    return this.cad.categorias.filter((c) => c.ativo && (!natureza || c.natureza === natureza) &&
      (!marca || !c.marcas || !c.marcas.length || c.marcas.includes(marca)));
  },
  contaBancaria(id) { return this.cad.contasBancarias.find((c) => c.id === id); },
  navegar(rota) { location.hash = '#/' + rota; },
  async recarregarCadastros() { this.cad = await api('cadastros.listar', {}); },
  abrirConta: (id) => contas.abrirDetalhe(id),
  atualizarContadores: () => atualizarContadores(),
};

/**
 * Rotas. "oculta": abre por botão dentro de outra tela, sem item no menu.
 * "contador": status somados no número ao lado do item (pode variar por perfil).
 */
const ROTAS = [
  { id: 'para-fazer', titulo: 'Para fazer', perfis: ['FINANCEIRO'], icone: 'caixa', contador: (r) => r.contadores.paraFazer, tela: contas.telaParaFazer },
  { id: 'para-aprovar', titulo: 'Para aprovar', perfis: ['APROVADOR'], icone: 'check', contador: (r) => r.contadores.aguardando, tela: contas.telaParaAprovar },
  { id: 'contas', titulo: 'Contas a pagar', curto: 'Contas', perfis: ['FINANCEIRO', 'APROVADOR', 'GESTOR'], icone: 'lista',
    contador: () => (app.tem('FINANCEIRO') ? (r) => r.contadores.contasPendentes : null), tela: contas.telaTodas },
  { id: 'a-pagar', titulo: 'Confirmar pagamento', curto: 'Pagamentos', perfis: ['FINANCEIRO'], icone: 'carteira', contador: (r) => r.contadores.aguardando + r.contadores.aprovadas, tela: contas.telaAPagar },
  { id: 'nova-solicitacao', titulo: 'Nova solicitação', curto: 'Solicitar', perfis: ['GERENTE'], icone: 'mais', tela: contas.telaNovaSolicitacao },
  { id: 'minhas', titulo: 'Minhas solicitações', curto: 'Minhas', perfis: ['GERENTE'], icone: 'lista', tela: contas.telaMinhas },
  { id: 'lancar', titulo: 'Nova conta', perfis: ['FINANCEIRO'], oculta: true, pai: 'contas', tela: contas.telaLancar },
  { id: 'importar', titulo: 'Importar contas do Arius', perfis: ['FINANCEIRO'], oculta: true, pai: 'contas', tela: telaImportar },
  { id: 'holerites', titulo: 'Importar holerites', perfis: ['FINANCEIRO'], oculta: true, pai: 'contas', tela: telaHolerites },
  { id: 'conciliacao', titulo: 'Extratos e Soft Up', curto: 'Extratos', perfis: ['FINANCEIRO', 'APROVADOR', 'GESTOR'], icone: 'entrada', tela: telaConciliacao },
  { id: 'painel', titulo: 'Painel', perfis: ['FINANCEIRO', 'APROVADOR', 'GESTOR'], icone: 'grafico', tela: rel.telaPainel },
  { id: 'dre', titulo: 'DRE gerencial', curto: 'DRE', perfis: ['GESTOR'], icone: 'tabela', tela: rel.telaDre },
  { id: 'receitas', titulo: 'Receitas', perfis: ['FINANCEIRO', 'APROVADOR', 'GESTOR'], icone: 'entrada', tela: fin.telaReceitas },
  { id: 'relatorios', titulo: 'Relatórios', perfis: ['FINANCEIRO', 'APROVADOR', 'GESTOR', 'ADMIN'], icone: 'tabela', tela: telaRelatorios },
  { id: 'saldos', titulo: 'Contas e saldos', curto: 'Saldos', perfis: ['FINANCEIRO', 'APROVADOR', 'GESTOR'], icone: 'carteira', tela: telaSaldos },
  { id: 'recorrentes', titulo: 'Contas recorrentes', perfis: ['FINANCEIRO', 'APROVADOR', 'GESTOR'], oculta: true, pai: 'contas', tela: fin.telaRecorrentes },
  { id: 'fornecedores', titulo: 'Fornecedores', perfis: ['FINANCEIRO'], icone: 'pessoas', tela: fin.telaFornecedores },
  { id: 'usuarios', titulo: 'Usuários e acessos', curto: 'Usuários', grupo: 'Administração', perfis: ['ADMIN'], icone: 'pessoas', tela: adm.telaUsuarios },
  { id: 'empresas', titulo: 'Empresas e contas bancárias', curto: 'Empresas', grupo: 'Administração', perfis: ['ADMIN'], icone: 'caixa', tela: adm.telaEmpresas },
  { id: 'categorias', titulo: 'Plano de contas', grupo: 'Administração', perfis: ['ADMIN'], icone: 'lista', tela: adm.telaCategorias },
  { id: 'configuracoes', titulo: 'Configurações', grupo: 'Administração', perfis: ['ADMIN'], icone: 'engrenagem', tela: adm.telaConfiguracoes },
  { id: 'historico', titulo: 'Histórico e integridade', curto: 'Histórico', grupo: 'Administração', perfis: ['ADMIN'], icone: 'lista', tela: adm.telaHistorico },
];

const rotasPermitidas = () => ROTAS.filter((r) => app.tem(...r.perfis));
/** Quem só acompanha (gestor) começa pelo painel; os demais, pela primeira tarefa do menu. */
const rotaInicial = (menu) => (app.tem('GESTOR') && !app.tem('FINANCEIRO', 'APROVADOR', 'GERENTE') && menu.find((r) => r.id === 'painel')) || menu[0];
const rotasDoMenu = () => rotasPermitidas().filter((r) => !r.oculta);
/** Contador do menu: lista de status somados, ou função que lê o número na resposta de contas.listar. */
const statusDoContador = (r) => (typeof r.contador === 'function' && r.contador.length === 0 ? r.contador() : r.contador);

// ---------------------------------------------------------------------------
// Login e troca de senha
// ---------------------------------------------------------------------------

function telaLogin(mensagem) {
  pararAvisos();
  const usuario = h('input', { autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true });
  const senha = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const erro = h('p', { class: 'mensagem ' + (mensagem ? 'aviso' : 'erro'), hidden: !mensagem }, mensagem || '');
  const botao = h('button', { class: 'primario', type: 'submit' }, 'Entrar');
  const form = h('form', { class: 'login-corpo', onsubmit: async (e) => {
    e.preventDefault();
    erro.hidden = true;
    await comBotao(botao, async () => {
      try {
        const r = await api('auth.login', { login: usuario.value.trim().toLowerCase(), senha: senha.value });
        sessao.token = r.token; sessao.usuario = r.usuario; sessao.expiraEm = r.expiraEm;
        salvarSessao();
        senha.value = '';
        await iniciar({ acabouDeEntrar: true });
      } catch (err) {
        erro.className = 'mensagem erro'; erro.textContent = err.message; erro.hidden = false;
      }
    });
  } },
  h('h1', null, CONFIG.NOME_APP),
  h('label', { class: 'campo' }, 'Usuário', usuario),
  h('label', { class: 'campo' }, 'Senha', senha),
  erro, botao,
  h('p', { class: 'secundario pequeno' }, 'Esqueceu a senha? Peça ao administrador uma nova senha provisória.'));
  limpar(raiz, h('main', { class: 'login' },
    h('div', { class: 'login-cartao' },
      h('div', { class: 'login-marca' }, h('img', { src: CONFIG.MARCAS.kaluf.arquivo, alt: 'Kaluf & Gomes Soluções Empresariais' })),
      form)));
  usuario.focus();
}

function telaTrocarSenha() {
  const atual = h('input', { type: 'password', autocomplete: 'current-password' });
  const nova = h('input', { type: 'password', autocomplete: 'new-password' });
  const repete = h('input', { type: 'password', autocomplete: 'new-password' });
  const erro = h('p', { class: 'mensagem erro', hidden: true });
  const botao = h('button', { class: 'primario', type: 'submit' }, 'Salvar nova senha');
  limpar(raiz, h('main', { class: 'login' }, h('div', { class: 'login-cartao' },
    h('div', { class: 'login-marca' }, h('img', { src: CONFIG.MARCAS.kaluf.arquivo, alt: 'Kaluf & Gomes' })),
    h('form', { class: 'login-corpo', onsubmit: async (e) => {
      e.preventDefault();
      erro.hidden = true;
      if (nova.value !== repete.value) { erro.textContent = 'A confirmação não é igual à nova senha.'; erro.hidden = false; return; }
      await comBotao(botao, async () => {
        try {
          await api('auth.alterarSenha', { senhaAtual: atual.value, novaSenha: nova.value });
          sessao.usuario.trocarSenha = false; salvarSessao();
          toast('Senha alterada.');
          await iniciar();
        } catch (err) { erro.textContent = err.message; erro.hidden = false; }
      });
    } },
    h('h1', null, 'Crie sua senha'),
    h('p', { class: 'secundario' }, 'Para continuar, troque a senha provisória por uma só sua: mínimo de 10 caracteres, com letras e números, sem conter seu usuário.'),
    h('label', { class: 'campo' }, 'Senha atual (a provisória)', atual),
    h('label', { class: 'campo' }, 'Nova senha', nova),
    h('label', { class: 'campo' }, 'Repita a nova senha', repete),
    erro, botao,
    h('button', { type: 'button', class: 'discreto', onclick: sair }, 'Sair')))));
  atual.focus();
}

async function sair() {
  try { await api('auth.logout', {}); } catch (e) { /* a sessão já pode ter expirado */ }
  limparSessao();
  telaLogin();
}

quandoPerderSessao((msg) => { limparSessao(); telaLogin(msg || 'Sua sessão terminou. Entre novamente.'); });

// ---------------------------------------------------------------------------
// Estrutura
// ---------------------------------------------------------------------------

const els = {};

function placaMarca() {
  const m = CONFIG.MARCAS[sessao.usuario.marca] || CONFIG.MARCAS['genial-mix'];
  return h('div', { class: 'placa-marca' + (m.fundo === 'claro' ? ' clara' : '') }, h('img', { src: m.arquivo, alt: m.nome }));
}

function botaoSino() {
  const cont = h('span', { class: 'contador', hidden: true });
  const b = h('button', { class: 'sino', type: 'button', 'aria-label': 'Avisos', onclick: (e) => { e.stopPropagation(); abrirListaAvisos(b); } }, icone('sino'), cont);
  b.contador = cont;
  return b;
}

function montarEstrutura() {
  const rotas = rotasDoMenu();
  const menu = h('nav', { class: 'menu', 'aria-label': 'Menu principal' });
  let grupo = null;
  rotas.forEach((r) => {
    if (r.grupo && r.grupo !== grupo) { grupo = r.grupo; menu.append(h('div', { class: 'grupo' }, grupo)); }
    r.linkMenu = h('a', { href: '#/' + r.id }, h('span', null, r.titulo), statusDoContador(r) ? h('span', { class: 'contador', hidden: true }) : null);
    menu.append(r.linkMenu);
  });
  const perfisTexto = Object.keys(app.perfis).map((p) => ({ GERENTE: 'Gerente', FINANCEIRO: 'Financeiro', APROVADOR: 'Aprovação', GESTOR: 'Gestão', ADMIN: 'Administração' }[p])).join(', ');
  els.sinoTopo = botaoSino();
  els.sinoMovel = botaoSino();
  els.titulo = h('h1');
  els.subtitulo = h('p', { class: 'secundario', hidden: true });
  els.conteudo = h('div', { class: 'conteudo' });
  els.alertaVencidas = h('div', { class: 'alerta-vencidas', role: 'alert', hidden: true });
  els.convitePush = h('div', { class: 'convite-push', hidden: true });

  const movel = rotas.slice(0, rotas.length > 5 ? 4 : 5);
  const abas = h('nav', { class: 'abas-movel', 'aria-label': 'Atalhos' },
    movel.map((r) => {
      r.linkAba = h('a', { href: '#/' + r.id }, icone(r.icone), h('span', null, r.curto || r.titulo), statusDoContador(r) ? h('span', { class: 'contador', hidden: true }) : null);
      return r.linkAba;
    }),
    rotas.length > 5 ? (els.abaMais = h('a', { href: '#/mais' }, icone('lista'), h('span', null, 'Mais'))) : null);

  window.__usuarioNome = sessao.usuario.nome; // aparece no rodapé dos PDFs
  window.__usuarioId = sessao.usuario.id; // filtros fixos são por pessoa neste aparelho
  limpar(raiz, h('div', { class: 'app' },
    h('aside', { class: 'lateral' },
      placaMarca(), menu,
      h('div', { class: 'lateral-rodape' },
        h('div', { class: 'quem' }, sessao.usuario.nome),
        h('div', null, perfisTexto),
        h('button', { type: 'button', onclick: sair }, 'Sair'))),
    h('div', { class: 'principal' },
      h('header', { class: 'barra-movel' }, placaMarca(), els.sinoMovel),
      h('div', { class: 'topo' }, h('div', { class: 'titulo' }, els.titulo, els.subtitulo), els.sinoTopo),
      h('main', { id: 'conteudo', tabindex: '-1' }, els.convitePush, els.alertaVencidas, els.conteudo),
      h('footer', { class: 'creditos' }, 'Desenvolvido por Kaluf & Gomes Soluções Empresariais · versão ' + VERSAO_TELA)),
    abas));
}

function telaMais() {
  return h('div', { class: 'bloco' }, h('nav', { class: 'menu', style: { gap: '4px' } },
    rotasDoMenu().map((r) => h('a', { href: '#/' + r.id, style: { color: 'var(--tinta)' } }, r.titulo)),
    h('a', { href: '#', style: { color: 'var(--st-devolvido)' }, onclick: (e) => { e.preventDefault(); sair(); } }, 'Sair')));
}

async function rotear() {
  if (!sessao.token || !els.conteudo) return;
  const id = (location.hash.replace(/^#\/?/, '') || '').split('?')[0];
  const rotas = rotasPermitidas();
  const menu = rotasDoMenu();
  const rota = id === 'mais' ? { id: 'mais', titulo: 'Mais opções', tela: telaMais } : rotas.find((r) => r.id === id) || rotaInicial(menu);
  if (!rota) { limpar(els.conteudo, h('div', { class: 'vazio' }, 'Seu usuário ainda não tem nenhum perfil de acesso. Fale com o administrador.')); return; }
  const marcada = rota.pai ? rotas.find((r) => r.id === rota.pai) || rota : rota;
  rotas.forEach((r) => {
    if (r.linkMenu) r.linkMenu.classList.toggle('ativo', r === marcada);
    if (r.linkAba) r.linkAba.classList.toggle('ativo', r === marcada);
  });
  if (els.abaMais) els.abaMais.classList.toggle('ativo', rota.id === 'mais' || !marcada.linkAba);
  els.titulo.textContent = rota.titulo;
  els.subtitulo.hidden = true;
  document.title = rota.titulo + ' · ' + CONFIG.NOME_APP;
  tituloBase = document.title;
  limpar(els.conteudo, h('div', { class: 'vazio' }, 'Carregando…'));
  const inicioTela = Date.now();
  try {
    const tela = await rota.tela({ app, subtitulo: (t) => { els.subtitulo.textContent = t; els.subtitulo.hidden = !t; } });
    limpar(els.conteudo, tela);
  } catch (e) {
    if (e instanceof ErroApi && e.codigo === 'NAO_AUTENTICADO') return;
    limpar(els.conteudo, h('div', { class: 'vazio' }, h('p', null, e.message || 'Não foi possível carregar.'),
      h('button', { onclick: rotear }, 'Tentar de novo')));
  }
  // A maioria das telas já trouxe os números do menu junto com a lista: não precisa ir de novo ao servidor.
  if (ultimosContadores < inicioTela) atualizarContadores();
}
app.recarregar = rotear;

/** Listas que se atualizam sozinhas quando chega um aviso (sem perder nada que a pessoa esteja digitando). */
const ROTAS_AUTO = ['para-fazer', 'para-aprovar', 'a-pagar', 'minhas'];
function atualizarListaAberta() {
  const id = (location.hash.replace(/^#\/?/, '') || '').split('?')[0] || (rotaInicial(rotasDoMenu()) || {}).id;
  if (!ROTAS_AUTO.includes(id) || document.querySelector('.painel, .dialogo, .barra-lote:not([hidden])')) return false;
  // Alguém digitando uma busca ou com contas marcadas: não recarrega por baixo dela.
  if ([...document.querySelectorAll('#conteudo input[type=search]')].some((x) => x.value) || document.querySelector('#conteudo input[type=checkbox]:checked')) return false;
  rotear();
  return true;
}

let jaAvisouVencidas = false;
let ultimosContadores = 0;
/** Números do menu e faixa de vencidas, a partir de qualquer resposta de contas.listar. */
function aplicarContadores(r) {
  if (!r || !r.contadores || !els.conteudo) return;
  ultimosContadores = Date.now();
  rotasDoMenu().filter((x) => statusDoContador(x)).forEach((rota) => {
    const regra = statusDoContador(rota);
    const n = typeof regra === 'function' ? (regra(r) || 0) : regra.reduce((s, st) => s + ((r.resumoPorStatus[st] || {}).quantidade || 0), 0);
    [rota.linkMenu, rota.linkAba].forEach((l) => {
      const c = l && l.querySelector('.contador');
      if (c) { c.textContent = n; c.hidden = n === 0; }
    });
  });
  mostrarVencidas(r.vencidasVisiveis || 0);
}
aoReceber('contas.listar', aplicarContadores);
async function atualizarContadores() {
  const rotas = rotasDoMenu().filter((r) => statusDoContador(r));
  if (!app.tem('GERENTE', 'FINANCEIRO', 'APROVADOR', 'GESTOR')) return;
  try {
    const r = await api('contas.listar', { porPagina: 1 });
    if (r) return; // aplicado pelo aoReceber
    rotas.forEach((rota) => {
      const regra = statusDoContador(rota);
      const n = typeof regra === 'function' ? (regra(r) || 0) : regra.reduce((s, st) => s + ((r.resumoPorStatus[st] || {}).quantidade || 0), 0);
      [rota.linkMenu, rota.linkAba].forEach((l) => {
        const c = l && l.querySelector('.contador');
        if (c) { c.textContent = n; c.hidden = n === 0; }
      });
    });
    mostrarVencidas(r.vencidasVisiveis || 0);
  } catch (e) { /* contadores são só ajuda visual */ }
}

/** Faixa fixa no topo enquanto houver conta vencida sem pagamento; na entrada, também um pop-up. */
function mostrarVencidas(n) {
  if (!els.alertaVencidas) return;
  const destino = app.tem('FINANCEIRO', 'APROVADOR', 'GESTOR') ? 'contas?vencidas=1' : 'minhas';
  const abrir = () => { location.hash = '#/' + destino; if (destino.startsWith('contas')) rotear(); };
  els.alertaVencidas.hidden = !n;
  if (!n) return;
  const texto = n === 1 ? '1 conta vencida e ainda não paga' : n + ' contas vencidas e ainda não pagas';
  limpar(els.alertaVencidas, h('span', null, '⚠ ', h('b', null, texto)), h('button', { class: 'discreto', onclick: abrir }, 'Ver'));
  if (!jaAvisouVencidas) { jaAvisouVencidas = true; toast('Atenção: ' + texto + '.', { tipo: 'urgente', duracao: 10000, acao: { rotulo: 'Ver', fn: abrir } }); }
}

/** Convite para receber avisos com o app fechado (o navegador exige um toque da pessoa). */
function mostrarConvitePush() {
  if (!els.convitePush) return;
  const sit = situacaoPush();
  if (!['pendente', 'instalar'].includes(sit)) { els.convitePush.hidden = true; return; }
  const fechar = h('button', { class: 'discreto', onclick: () => { els.convitePush.hidden = true; } }, 'Agora não');
  if (sit === 'instalar') {
    limpar(els.convitePush, h('span', null, 'Para receber avisos no iPhone com o app fechado, instale o app: Compartilhar → Adicionar à Tela de Início, e abra pelo ícone.'), fechar);
  } else {
    const b = h('button', { class: 'primario' }, 'Ativar avisos');
    b.onclick = () => comBotao(b, async () => {
      const r = await ativarPush(true);
      toast(r.mensagem, { tipo: r.ok ? '' : 'erro', duracao: 9000 });
      mostrarConvitePush();
    });
    limpar(els.convitePush, h('span', null, 'Receba os avisos neste aparelho mesmo com o app fechado.'), b, fechar);
  }
  els.convitePush.hidden = false;
}

// ---------------------------------------------------------------------------
// Avisos: sininho, pop-up, som e notificação do sistema
// ---------------------------------------------------------------------------

let timerAvisos = null;
let vistos = new Set();
let primeiraLeitura = true;
let tituloBase = document.title;
let piscar = null;

function pararAvisos() { clearInterval(timerAvisos); timerAvisos = null; pararPiscar(); }
function pararPiscar() { clearInterval(piscar); piscar = null; document.title = tituloBase; }

function bipe() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.18].forEach((t) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.15);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.16);
    });
  } catch (e) { /* som indisponível */ }
}

let ticsEscondido = 0;
async function verificarAvisos(forcar) {
  // App minimizado ou em outra aba: consulta só a cada 3 minutos (o aviso com o app fechado chega pelo Firebase). Ao reabrir, consulta na hora.
  if (document.hidden && forcar !== true && (++ticsEscondido % 3) !== 0) return;
  if (!document.hidden) ticsEscondido = 0;
  let r;
  try { r = await api('notificacoes.listar', { apenasNaoLidas: true }); } catch (e) { return; }
  [els.sinoTopo, els.sinoMovel].forEach((s) => { if (s) { s.contador.textContent = r.naoLidas; s.contador.hidden = !r.naoLidas; } });
  const novos = r.itens.filter((n) => !vistos.has(n.id));
  novos.forEach((n) => vistos.add(n.id));
  // Na entrada só atualiza o contador: o que já estava pendente aparece nas listas.
  if (primeiraLeitura) { primeiraLeitura = false; return; }
  if (!novos.length) return;
  const urgente = novos.some((n) => /URGENTE/.test(n.tipo));
  novos.slice(0, 3).forEach((n) => toast(n.titulo, { tipo: /URGENTE/.test(n.tipo) ? 'urgente' : '', duracao: 12000,
    acao: { rotulo: 'Abrir', fn: () => abrirAviso(n) } }));
  if (app.tem('FINANCEIRO', 'APROVADOR')) bipe();
  if (document.hidden && !piscar) {
    let alterna = false;
    piscar = setInterval(() => { alterna = !alterna; document.title = alterna ? '(' + r.naoLidas + ') ' + (urgente ? 'URGENTE · ' : '') + 'Novo aviso' : tituloBase; }, 1000);
  }
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const opc = { body: novos[0].titulo, icon: 'icone-192.png', badge: 'icone-192.png', tag: novos[0].id, data: { contaId: novos[0].contaId } };
      if (reg) reg.showNotification(CONFIG.NOME_APP, opc); else new Notification(CONFIG.NOME_APP, opc);
    } catch (e) { /* notificação do sistema indisponível */ }
  }
  if (!atualizarListaAberta()) atualizarContadores();
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) { pararPiscar(); if (sessao.token) verificarAvisos(); } });

async function abrirAviso(n) {
  try { await api('notificacoes.marcarLidas', { ids: [n.id] }); } catch (e) { /* segue */ }
  verificarAvisos();
  if (n.contaId) { app.abrirConta(n.contaId); return; }
  const rota = { APROVADA_LOTE: 'a-pagar', AGUARDANDO_APROVACAO_LOTE: 'para-aprovar', PAGAS_EXTRATO_LOTE: 'contas', PAGAS_LOTE: 'minhas',
    EXTRATO_PENDENTE_LOTE: 'conciliacao', RECEITAS_EXTRATO_LOTE: 'receitas' }[n.tipo];
  if (rota) app.navegar(rota);
}

async function abrirListaAvisos(ancora) {
  document.querySelectorAll('.lista-avisos').forEach((x) => x.remove());
  const caixa = h('div', { class: 'lista-avisos', role: 'dialog', 'aria-label': 'Avisos' }, h('div', { class: 'vazio' }, 'Carregando…'));
  ancora.parentElement.style.position = 'relative';
  ancora.after(caixa);
  const fechar = (e) => { if (!caixa.contains(e.target)) { caixa.remove(); document.removeEventListener('click', fechar); } };
  setTimeout(() => document.addEventListener('click', fechar));
  try {
    const r = await api('notificacoes.listar', {});
    const sit = situacaoPush();
    const permitir = sit === 'pendente' || (sit === 'sem-firebase' && 'Notification' in window && Notification.permission === 'default')
      ? h('button', { class: 'item', onclick: async () => { caixa.remove(); const r = await ativarPush(true); toast(r.mensagem, { tipo: r.ok ? '' : 'erro', duracao: 9000 }); mostrarConvitePush(); } },
        'Receber avisos neste aparelho mesmo com o app fechado')
      : sit === 'negado' ? h('div', { class: 'item secundario pequeno' }, 'Os avisos estão bloqueados neste aparelho. Libere em Ajustes/Configurações → Notificações para este app.') : null;
    limpar(caixa,
      r.itens.length ? r.itens.map((n) => h('button', { class: 'item' + (n.lida ? '' : ' nao-lido'), onclick: () => { caixa.remove(); abrirAviso(n); } },
        h('div', null, n.titulo), h('div', { class: 'secundario pequeno' }, new Date(n.criadaEm).toLocaleString('pt-BR')))) : h('div', { class: 'vazio' }, 'Nenhum aviso por enquanto.'),
      r.naoLidas ? h('button', { class: 'item', onclick: async () => { await api('notificacoes.marcarLidas', { todas: true }); caixa.remove(); verificarAvisos(); } }, 'Marcar todos como lidos') : null,
      permitir);
  } catch (e) { limpar(caixa, h('div', { class: 'vazio' }, e.message)); }
}

// ---------------------------------------------------------------------------
// Início
// ---------------------------------------------------------------------------

async function iniciar(opcoes) {
  if (!carregarSessao()) return telaLogin();
  if (sessao.usuario && sessao.usuario.trocarSenha) return telaTrocarSenha();
  // Logo depois do login o servidor já mandou o usuário: não precisa perguntar de novo (uma chamada a menos).
  const acabouDeEntrar = !!(opcoes && opcoes.acabouDeEntrar && sessao.usuario && sessao.usuario.perfis);
  try {
    // As duas leituras vão juntas para o servidor (a entrada fica mais rápida).
    const [meR, cadR] = await Promise.allSettled([
      acabouDeEntrar ? Promise.resolve({ usuario: sessao.usuario }) : api('auth.me', {}),
      api('cadastros.listar', {}),
    ]);
    if (meR.status === 'rejected') throw meR.reason;
    const me = meR.value;
    sessao.usuario = me.usuario; salvarSessao();
    if (me.usuario.trocarSenha) return telaTrocarSenha();
    app.perfis = me.usuario.perfis || {};
    if (cadR.status === 'fulfilled') app.cad = cadR.value; else await app.recarregarCadastros();
  } catch (e) {
    if (e.codigo === 'NAO_AUTENTICADO') return;
    limpar(raiz, h('main', { class: 'login' }, h('div', { class: 'login-cartao' }, h('div', { class: 'login-corpo' },
      h('p', { class: 'mensagem erro' }, e.message), h('button', { class: 'primario', onclick: iniciar }, 'Tentar de novo')))));
    return;
  }
  montarEstrutura();
  vistos = new Set(); primeiraLeitura = true; jaAvisouVencidas = false;
  const contaDoAviso = (location.hash.match(/conta=(cta_[A-Za-z0-9]+)/) || [])[1];
  if (contaDoAviso) history.replaceState(null, '', location.pathname);
  await rotear();
  if (contaDoAviso) app.abrirConta(contaDoAviso);
  if (situacaoPush() === 'ativo') ativarPush(false); // renova o registro do aparelho a cada entrada
  mostrarConvitePush();
  verificarAvisos();
  pararAvisos();
  // Consulta de avisos: no mínimo a cada 2 minutos, e só com a aba visível (os avisos também chegam pela notificação).
  timerAvisos = setInterval(() => { if (!document.hidden) verificarAvisos(); }, Math.max(120, CONFIG.INTERVALO_AVISOS_SEG || 0) * 1000);
}

// Voltou para a aba depois de um tempo fora: confere os avisos na hora.
let saiuEm = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { saiuEm = Date.now(); return; }
  if (sessao.token && timerAvisos && Date.now() - saiuEm > 60000) verificarAvisos();
});

window.addEventListener('hashchange', rotear);
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* app funciona sem instalação */ });
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (!e.data) return;
    if (e.data.contaId) app.abrirConta(e.data.contaId);
    else if (e.data.rota) app.navegar(e.data.rota);
  });
}
iniciar();
