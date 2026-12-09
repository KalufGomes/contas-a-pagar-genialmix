/**
 * telas-conciliacao.js — Extratos bancários (importar e classificar), vendas do
 * Soft Up cruzadas com o extrato, e importação dos holerites.
 *
 * Os arquivos são lidos no aparelho (leitores.js); só as linhas vão ao servidor,
 * em lotes. O número completo da conta bancária nunca sai do aparelho.
 */
import { api } from './api.js';
import { app } from './app.js';
import {
  h, limpar, reais, data, hojeIso, toast, dialogo, comBotao, campoValor, opcoes,
  exportarPlanilha, reaisPlanilha, lerPlanilha, lerTextoPdf, fixarFiltros, pedirMotivo,
} from './ui.js';
import { opcoesCategorias, opcoesFiltroCategoria } from './telas-contas.js';
import { lerOfx, lerExtratoExcel, lerSoftUp, menosUmMes, lerHolerites, vencimentoDoHolerite, comparavel } from './leitores.js';

const LOTE_EXTRATO = 100;
const LOTE_VENDAS = 150;

const SITUACAO = {
  PENDENTE: { nome: 'Para classificar', cor: 'urgente' },
  CONCILIADO: { nome: 'Baixa de conta a pagar', cor: 'ok' },
  LANCADO: { nome: 'Lançado', cor: 'ok' },
  TRANSFERENCIA: { nome: 'Transferência / aplicação', cor: '' },
  IGNORADO: { nome: 'Ignorado', cor: '' },
  DUPLICADO: { nome: 'Duplicado (já lançado à mão)', cor: '' },
  EXCLUIDO: { nome: 'Excluído (importado errado)', cor: '' },
};
const CLASSIFICACAO = {
  DUPLICADO: 'Já lançado à mão', EXCLUIDO: 'Importado errado', CONTA_A_PAGAR: 'Conta a pagar', VARIAS_CONTAS: 'Várias contas', SALARIOS: 'Salários (holerites)', DESPESA: 'Despesa',
  RECEITA: 'Receita', RECEITA_VENDA: 'Receita de vendas', TRANSFERENCIA: 'Transferência', INVESTIMENTO_OU_OUTRO: 'Ignorado',
  APLICACAO: 'Aplicação', RESGATE: 'Resgate da aplicação', TRANSFERENCIA_CONTA: 'Transferência entre contas',
};
const VENDA = {
  RECEBIDO: { nome: 'Recebido no banco — falta baixar no Soft Up', curto: 'Recebido (baixar no Soft Up)', cor: 'ok' },
  PROVAVEL: { nome: 'Provável — confirme', curto: 'Provável', cor: 'aviso' },
  EM_ABERTO: { nome: 'Ainda não pago', curto: 'Não pago', cor: 'urgente' },
  BAIXADA_SOFTUP: { nome: 'Já baixada no Soft Up', curto: 'Baixada no Soft Up', cor: '' },
};
const etiqueta = (texto, cor) => h('span', { class: 'etiqueta' + (cor === 'urgente' ? ' urgente' : cor === 'ok' ? ' ok' : cor === 'aviso' ? ' aviso' : '') }, texto);
const contaNome = (id) => { const c = app.contaBancaria(id); return c ? c.apelido + (c.contaFinal ? ' · final ' + c.contaFinal : '') : ''; };
const nomeCategoria = (id) => { const c = app.categoria(id); return c ? c.codigo + ' ' + c.nome : ''; };
const temGenial = () => app.cad.empresas.some((e) => e.marca === 'genial-mix');

// ---------------------------------------------------------------------------
// Tela principal (duas abas)
// ---------------------------------------------------------------------------

export async function telaConciliacao(ctx) {
  const area = h('div');
  const aba = /aba=softup/.test(location.hash) ? 'softup' : 'extratos';
  const botoes = {};
  const abrir = async (qual) => {
    Object.entries(botoes).forEach(([k, b]) => b.classList.toggle('primario', k === qual));
    limpar(area, h('div', { class: 'vazio' }, 'Carregando…'));
    try { limpar(area, await (qual === 'softup' ? telaVendas(ctx) : telaExtratos(ctx))); } catch (e) { limpar(area, h('p', { class: 'mensagem erro' }, e.message)); }
  };
  botoes.extratos = h('button', { onclick: () => abrir('extratos') }, 'Extratos bancários');
  if (temGenial()) botoes.softup = h('button', { onclick: () => abrir('softup') }, 'Vendas do Soft Up (Genial)');
  await abrir(aba === 'softup' && botoes.softup ? 'softup' : 'extratos');
  return [h('div', { class: 'acoes' }, Object.values(botoes)), area];
}

// ---------------------------------------------------------------------------
// Extratos
// ---------------------------------------------------------------------------

async function telaExtratos({ subtitulo }) {
  const fin = app.tem('FINANCEIRO');
  subtitulo('Importe o extrato (OFX ou Excel): as contas pagas recebem baixa sozinhas, tarifas e IOF são lançados, as vendas viram receita. O que o sistema não souber fica "Para classificar".');
  const f = {
    empresa: h('select', null, opcoes(app.cad.empresas.map((e) => [e.id, e.nome]), '', 'Todas')),
    conta: h('select'),
    situacao: h('select', null, opcoes(Object.entries(SITUACAO).map(([k, v]) => [k, v.nome]), fin ? 'PENDENTE' : '', 'Todas')),
    tipo: h('select', null, opcoes([['CREDITO', 'Só entradas'], ['DEBITO', 'Só saídas']], '', 'Entradas e saídas')),
    de: h('input', { type: 'date' }), ate: h('input', { type: 'date' }),
    busca: h('input', { type: 'search', placeholder: 'Histórico, nome, CPF/CNPJ ou valor' }),
    categoria: h('select'),
  };
  const atualizarContas = () => {
    limpar(f.conta, opcoes(app.cad.contasBancarias.filter((c) => c.ativo && (!f.empresa.value || c.empresaId === f.empresa.value))
      .map((c) => [c.id, c.apelido + ' · final ' + c.contaFinal]), '', 'Todas'));
    const atual = f.categoria.value;
    limpar(f.categoria, opcoesFiltroCategoria(f.empresa.value, atual));
  };
  atualizarContas();
  const fixo = fixarFiltros('extratos', f);
  atualizarContas(); fixo.restaurar(['conta', 'categoria']);
  const resumo = h('div', { class: 'resumo' });
  const lista = h('div', { class: 'bloco rolagem' });
  let itens = [];
  // Seleção para excluir em lote (movimento que já foi lançado à mão, ou importado na conta errada)
  const marcados = new Set();
  const infoSel = h('span', { class: 'num' });
  const barraSel = h('div', { class: 'barra-lote', hidden: true }, infoSel,
    h('button', { class: 'primario', onclick: () => classificarSelecionados(itens.filter((m) => marcados.has(m.id)), () => { marcados.clear(); carregar(); }) }, 'Classificar selecionados'),
    h('button', { class: 'primario perigo', onclick: () => excluirSelecionados() }, 'Excluir selecionados'),
    h('button', { class: 'discreto', onclick: () => { marcados.clear(); desenhar(); } }, 'Desmarcar'));
  const atualizarSel = () => {
    const sel = itens.filter((m) => marcados.has(m.id));
    infoSel.textContent = sel.length + (sel.length === 1 ? ' selecionado · ' : ' selecionados · ') + reais(sel.reduce((x, m) => x + m.valorCentavos, 0));
    barraSel.hidden = !sel.length;
  };
  const excluivel = (m) => fin && m.situacao !== 'DUPLICADO' && m.situacao !== 'EXCLUIDO';
  const excluirSelecionados = async () => {
    const ids = [...marcados];
    const escolha = await dialogo((fechar) => {
      let tipo = 'DUPLICADO';
      const motivo = h('textarea', { maxlength: 500, placeholder: 'Ex.: já lançado à mão em 05/11' });
      const erro = h('p', { class: 'mensagem erro', hidden: true });
      return [h('h2', null, 'Excluir ' + ids.length + (ids.length === 1 ? ' movimento do extrato' : ' movimentos do extrato')),
        h('div', { class: 'campo' },
          h('label', { class: 'check' }, h('input', { type: 'radio', name: 'tipo-exc', checked: true, onchange: () => { tipo = 'DUPLICADO'; } }),
            h('span', null, h('b', null, 'Já foi lançado à mão'), h('div', { class: 'secundario pequeno' }, 'Sai das pendências e não lança nada. Continua no saldo do banco (o lançamento manual é o que vale nos relatórios).'))),
          h('label', { class: 'check' }, h('input', { type: 'radio', name: 'tipo-exc', onchange: () => { tipo = 'EXCLUIDO'; } }),
            h('span', null, h('b', null, 'Importado errado'), h('div', { class: 'secundario pequeno' }, 'Extrato de outra conta ou linha que não aconteceu: sai também do saldo.')))),
        h('p', { class: 'secundario pequeno' }, 'O que estas linhas já tinham feito é desfeito: conta lançada pelo extrato é excluída, baixa de conta volta atrás, receita é cancelada. Se o mesmo extrato for importado de novo nesta conta, as linhas não voltam. Dá para restaurar depois (filtro Situação).'),
        h('label', { class: 'campo' }, 'Motivo', motivo), erro,
        h('div', { class: 'acoes fim' }, h('button', { onclick: () => fechar(null) }, 'Voltar'),
          h('button', { class: 'primario perigo', onclick: () => {
            if (motivo.value.trim().length < 5) { erro.textContent = 'Escreva o motivo (ao menos 5 caracteres).'; erro.hidden = false; return; }
            fechar({ tipo, motivo: motivo.value.trim() });
          } }, 'Excluir'))];
    });
    if (!escolha) return;
    try {
      let feitos = 0; const falhas = [];
      for (let i = 0; i < ids.length; i += 50) {
        const r = await api('extratos.excluirMovimentos', { movimentoIds: ids.slice(i, i + 50), tipo: escolha.tipo, motivo: escolha.motivo });
        feitos += r.excluidos; r.resultados.filter((x) => !x.ok).forEach((x) => falhas.push(x.mensagem));
      }
      toast(feitos + (feitos === 1 ? ' movimento excluído.' : ' movimentos excluídos.') + (falhas.length ? ' ' + falhas.length + ' não: ' + falhas[0] : ''), { tipo: falhas.length ? 'erro' : '', duracao: falhas.length ? 12000 : 4000 });
    } catch (e) { toast(e.message, { tipo: 'erro' }); }
    marcados.clear();
    carregar();
  };
  const restaurar = async (m, botao) => comBotao(botao, async () => {
    try { await api('extratos.restaurarMovimento', { movimentoId: m.id }); toast('Movimento voltou para "Para classificar".'); carregar(); } catch (e) { toast(e.message, { tipo: 'erro' }); }
  });
  const carregarSeq = {};
  const carregar = async () => {
    const minha = (carregarSeq.n = (carregarSeq.n || 0) + 1);
    const r = await api('extratos.movimentos', { empresaId: f.empresa.value || undefined, contaBancariaId: f.conta.value || undefined,
      situacao: f.situacao.value || undefined, tipo: f.tipo.value || undefined, de: f.de.value || undefined, ate: f.ate.value || undefined,
      busca: f.busca.value.trim() || undefined, categoriaId: f.categoria.value || undefined });
    if (minha !== carregarSeq.n) return; // chegou uma busca mais nova
    itens = r.itens;
    [...marcados].forEach((id) => { if (!itens.some((m) => m.id === id)) marcados.delete(id); });
    limpar(resumo, Object.entries(SITUACAO).filter(([k]) => r.resumoPorSituacao[k]).map(([k, v]) => {
      const x = r.resumoPorSituacao[k];
      return h('button', { class: 'discreto', onclick: () => { f.situacao.value = k; carregar(); } }, etiqueta(v.nome, v.cor), ' ', h('b', null, x.quantidade),
        x.entradasCentavos ? ' · +' + reais(x.entradasCentavos) : '', x.saidasCentavos ? ' · −' + reais(x.saidasCentavos) : '');
    }));
    desenhar();
  };
  const desenhar = () => {
    const selecionaveis = itens.filter(excluivel);
    const todos = h('input', { type: 'checkbox', 'aria-label': 'Selecionar todos', checked: selecionaveis.length > 0 && selecionaveis.every((m) => marcados.has(m.id)),
      onchange: () => { selecionaveis.forEach((m) => (todos.checked ? marcados.add(m.id) : marcados.delete(m.id))); desenhar(); } });
    atualizarSel();
    limpar(lista, !itens.length ? h('div', { class: 'vazio' }, f.situacao.value === 'PENDENTE' ? 'Nada para classificar. 🎉' : 'Nenhum movimento com esses filtros.') : h('table', { class: 'tabela' },
      h('thead', null, h('tr', null, fin ? h('th', null, selecionaveis.length ? todos : '') : null, ['Data', 'Conta', 'Histórico', 'Valor', 'Situação', ''].map((t, i) => h('th', { class: i === 3 ? 'direita' : '' }, t)))),
      h('tbody', null, itens.map((m) => h('tr', { class: m.situacao === 'EXCLUIDO' || m.situacao === 'DUPLICADO' ? 'apagada' : '' },
        fin ? h('td', null, excluivel(m) ? h('input', { type: 'checkbox', checked: marcados.has(m.id), 'aria-label': 'Selecionar movimento de ' + data(m.data),
          onchange: (e) => { e.target.checked ? marcados.add(m.id) : marcados.delete(m.id); atualizarSel(); } }) : null) : null,
        h('td', { class: 'num' }, data(m.data)), h('td', { class: 'pequeno' }, contaNome(m.contaBancariaId)),
        h('td', null, m.historico, m.contraparte && !comparavel(m.historico).includes(comparavel(m.contraparte)) ? h('div', { class: 'secundario pequeno' }, m.contraparte) : null,
          m.observacao ? h('div', { class: 'secundario pequeno' }, m.observacao) : null),
        h('td', { class: 'direita num', style: { color: m.valorCentavos > 0 ? 'var(--st-pago)' : null } }, (m.valorCentavos > 0 ? '+ ' : '− ') + reais(Math.abs(m.valorCentavos))),
        h('td', null, etiqueta(SITUACAO[m.situacao].nome, SITUACAO[m.situacao].cor), detalheMovimento(m), fin ? seletorPlataforma(m, carregar) : null),
        h('td', null, fin && podeMudar(m) ? h('button', { class: m.situacao === 'PENDENTE' ? 'primario' : 'discreto', onclick: () => classificar(m, carregar) },
          m.situacao === 'PENDENTE' ? 'Classificar' : 'Mudar') : null,
          fin && (m.situacao === 'DUPLICADO' || m.situacao === 'EXCLUIDO') ? h('button', { class: 'discreto', onclick: (e) => restaurar(m, e.currentTarget) }, 'Restaurar') : null))))));
  };
  let espera;
  Object.values(f).forEach((el) => el.addEventListener(el.type === 'search' ? 'input' : 'change', () => {
    if (el === f.empresa) atualizarContas();
    clearTimeout(espera); espera = setTimeout(carregar, el.type === 'search' ? 350 : 0);
  }));
  const exportar = h('button', { onclick: () => exportarPlanilha('extrato-' + hojeIso(), ['Data', 'Empresa', 'Conta', 'Histórico', 'Nome', 'CPF/CNPJ', 'Valor (R$)', 'Situação', 'Classificação', 'Categoria', 'Contas'],
    itens.map((m) => [data(m.data), app.nomeEmpresa(m.empresaId), contaNome(m.contaBancariaId), m.historico, m.contraparte, m.documento, reaisPlanilha(m.valorCentavos),
      SITUACAO[m.situacao].nome, CLASSIFICACAO[m.classificacao] || '', nomeCategoria(m.categoriaId), m.contas.map((c) => c.rotulo).join(', ')])) }, 'Exportar (Excel ou PDF)');
  const regras = fin ? [h('button', { onclick: () => telaRegras() }, 'Regras automáticas'), h('button', { onclick: () => telaImportacoes(carregar) }, 'Importações')] : null;
  await carregar();
  return [
    fin ? blocoImportarExtrato(carregar) : null,
    h('div', { class: 'bloco filtros' },
      h('label', { class: 'campo busca' }, 'Buscar', f.busca),
      h('label', { class: 'campo' }, 'Situação', f.situacao), h('label', { class: 'campo' }, 'Tipo', f.tipo),
      h('label', { class: 'campo' }, 'Empresa', f.empresa), h('label', { class: 'campo' }, 'Conta', f.conta),
      h('label', { class: 'campo' }, 'De', f.de), h('label', { class: 'campo' }, 'Até', f.ate), h('label', { class: 'campo' }, 'Categoria', f.categoria),
      h('div', { class: 'acoes', style: { alignSelf: 'end' } }, h('button', { class: 'primario', onclick: () => carregar() }, 'Filtrar'),
        h('button', { class: 'discreto', onclick: () => { fixo.limpar(); atualizarContas(); carregar(); } }, 'Limpar filtros'), exportar, regras)),
    resumo, barraSel, lista,
  ];
}

const podeMudar = (m) => m.situacao !== 'DUPLICADO' && m.situacao !== 'EXCLUIDO';

/** O que acontece com o que este movimento já fez, se ele for reclassificado ou excluído. */
function avisoDesfazer(m) {
  if (!m.contas.length) return null;
  const doExtrato = m.situacao === 'LANCADO';
  return h('p', { class: 'mensagem aviso' }, doExtrato
    ? 'A conta ' + m.contas.map((c) => c.rotulo).join(', ') + ' foi lançada por este movimento: ao mudar ou excluir, ela é excluída (fica no histórico).'
    : 'Este movimento deu baixa em ' + m.contas.map((c) => c.rotulo + ' ' + c.fornecedorNome).join(', ') + ': ao mudar ou excluir, a baixa é desfeita e a conta volta para onde estava (aprovada / aguardando).');
}

function detalheMovimento(m) {
  const partes = [];
  if (m.contas.length) partes.push(m.contas.map((c) => c.rotulo + ' ' + c.fornecedorNome).join(', '));
  if (m.categoriaId && !m.contas.length) partes.push(nomeCategoria(m.categoriaId));
  if (m.regra) partes.push('regra: ' + m.regra);
  if (m.transferenciaPara) partes.push((m.valorCentavos > 0 ? 'de ' : 'para ') + m.transferenciaPara);
  if (m.vendaId) partes.push(m.vendaNumero ? 'venda nº ' + m.vendaNumero : 'venda do Soft Up');
  return partes.length ? h('div', { class: 'secundario pequeno' }, partes.join(' · ')) : null;
}

function blocoImportarExtrato(depois) {
  const arquivo = h('input', { type: 'file', accept: '.ofx,.OFX,.xlsx,.xls,application/x-ofx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel' });
  const area = h('div');
  arquivo.addEventListener('change', async () => {
    const arq = arquivo.files[0];
    if (!arq) return;
    limpar(area, h('p', { class: 'secundario' }, 'Lendo o arquivo…'));
    let lido;
    try {
      lido = /\.ofx$/i.test(arq.name) || /<OFX>/i.test(await arq.slice(0, 2000).text()) ? lerOfx(await lerTextoOfx(arq)) : lerExtratoExcel(await lerPlanilha(arq));
    } catch (e) { limpar(area, h('p', { class: 'mensagem erro' }, e.message)); return; }
    mostrarPrevia(arq.name, lido, area, () => { arquivo.value = ''; depois(); });
  });
  return h('section', { class: 'bloco' }, h('h2', null, 'Importar extrato'),
    h('div', { class: 'grade-campos' }, h('label', { class: 'campo largo' }, 'Arquivo do banco',
      h('span', { class: 'dica' }, 'OFX (melhor) ou Excel. No Santander e no Inter: Extrato → exportar/salvar em OFX. Pode importar o mesmo período de novo: o que já entrou é pulado.'), arquivo)),
    area);
}

const ontemIso = () => { const d = new Date(hojeIso() + 'T12:00:00'); d.setDate(d.getDate() - 1); return d.toISOString().slice(0, 10); };

/** Resultado da comparação saldo do banco × saldo do sistema. */
export function avisoConferencia(c) {
  if (c.saldoSistemaCentavos === null) return h('div', { class: 'secundario pequeno' }, 'Saldo do banco em ' + data(c.data) + ': ' + reais(c.saldoBancoCentavos) + ' (a conta não tem saldo inicial até essa data para comparar).');
  if (c.bate) return h('div', { class: 'mensagem ok' }, '✅ Saldo bate com o banco em ' + data(c.data) + ': ' + reais(c.saldoBancoCentavos) + '.');
  return h('div', { class: 'mensagem erro' }, h('b', null, '⚠️ Saldo não bate com o banco em ' + data(c.data) + '. '),
    'Banco: ' + reais(c.saldoBancoCentavos) + ' · Sistema: ' + reais(c.saldoSistemaCentavos) + ' · diferença ' + reais(c.diferencaCentavos) + '. ',
    'Confira o saldo inicial, se falta importar algum período ou se há movimento excluído por engano (veja o relatório de conciliação).');
}

/** OFX costuma vir em Windows-1252 (acentos): tenta UTF-8 e cai para 1252. */
async function lerTextoOfx(arq) {
  const buf = await arq.arrayBuffer();
  const utf = new TextDecoder('utf-8').decode(buf);
  return utf.includes('�') ? new TextDecoder('windows-1252').decode(buf) : utf;
}

function mostrarPrevia(nomeArquivo, lido, area, depois) {
  // Extrato só entra em conta de banco: aplicação, caixa e PF não têm extrato próprio.
  const deBanco = app.cad.contasBancarias.filter((c) => c.ativo && (c.tipo || 'BANCO') === 'BANCO');
  const doFinal = deBanco.filter((c) => String(c.contaFinal).padStart(4, '0') === lido.contaFinal);
  const conta = h('select', null, opcoes(deBanco.map((c) => [c.id, app.nomeEmpresa(c.empresaId) + ' · ' + c.apelido + ' · final ' + c.contaFinal]),
    doFinal.length === 1 ? doFinal[0].id : '', 'Escolha a conta'));
  const avisoConta = h('p', { class: 'mensagem aviso', hidden: true });
  const conferirConta = () => {
    const cb = app.contaBancaria(conta.value);
    avisoConta.hidden = !(cb && lido.contaFinal && String(cb.contaFinal).padStart(4, '0') !== lido.contaFinal);
    avisoConta.textContent = '⚠️ O arquivo é da conta final ' + lido.contaFinal + ', mas a conta escolhida termina em ' + (cb ? cb.contaFinal : '') + '. Confira se é a conta certa antes de importar.';
  };
  conta.addEventListener('change', conferirConta);
  const entradas = lido.movimentos.filter((m) => m.valorCentavos > 0).reduce((s, m) => s + m.valorCentavos, 0);
  const saidas = lido.movimentos.filter((m) => m.valorCentavos < 0).reduce((s, m) => s - m.valorCentavos, 0);
  const futuros = lido.movimentos.filter((m) => m.data > hojeIso()).length;
  const deHoje = lido.movimentos.filter((m) => m.data === hojeIso());
  const soAteOntem = h('input', { type: 'checkbox', checked: true });
  const progresso = h('p', { class: 'secundario pequeno' });
  const resultado = h('div');
  const botao = h('button', { class: 'primario sucesso' }, 'Importar ' + lido.movimentos.length + ' movimentos');
  botao.onclick = () => comBotao(botao, async () => {
    const cb = app.contaBancaria(conta.value);
    if (!cb) { toast('Escolha de qual conta é o extrato.', { tipo: 'erro' }); return; }
    const limite = deHoje.length && soAteOntem.checked ? ontemIso() : hojeIso();
    const movs = lido.movimentos.filter((m) => m.data <= limite);
    // Saldo do banco no arquivo: se os movimentos de hoje ficaram de fora, desconta-os para comparar com o fim de ontem.
    let saldoBanco = lido.saldoBanco || null;
    if (saldoBanco && saldoBanco.data > limite) {
      const doDia = lido.movimentos.filter((m) => m.data > limite && m.data <= saldoBanco.data).reduce((x, m) => x + m.valorCentavos, 0);
      saldoBanco = { valorCentavos: saldoBanco.valorCentavos - doDia, data: limite };
    }
    const total = { novas: 0, repetidas: 0, erros: 0, PENDENTE: 0, CONCILIADO: 0, LANCADO: 0, TRANSFERENCIA: 0, IGNORADO: 0 };
    let extratoId; let baixas = 0; let vendas = null; let erro = ''; let conferencia = null;
    try {
      for (let i = 0; i < movs.length; i += LOTE_EXTRATO) {
        progresso.textContent = 'Importando ' + Math.min(i + LOTE_EXTRATO, movs.length) + ' de ' + movs.length + '…';
        const r = await api('extratos.importar', { empresaId: cb.empresaId, contaBancariaId: cb.id, formato: lido.formato, arquivo: nomeArquivo.slice(0, 120),
          periodoDe: lido.periodoDe || undefined, periodoAte: lido.periodoAte || undefined, extratoId, ultimo: i + LOTE_EXTRATO >= movs.length,
          saldoBanco: i + LOTE_EXTRATO >= movs.length && saldoBanco ? saldoBanco : undefined,
          itens: movs.slice(i, i + LOTE_EXTRATO) });
        extratoId = r.extratoId; baixas += r.baixas; if (r.vendas) vendas = r.vendas; if (r.conferencia) conferencia = r.conferencia;
        Object.keys(total).forEach((k) => { total[k] += r.contagem[k] || 0; });
        const falha = r.resultados.find((x) => x.situacao === 'ERRO');
        if (falha && !erro) erro = falha.mensagem;
      }
    } catch (e) { toast(e.message + ' O que já foi importado fica; importe o arquivo de novo para terminar (o repetido é pulado).', { tipo: 'erro', duracao: 15000 }); }
    progresso.textContent = '';
    limpar(resultado, h('div', { class: 'mensagem aviso' },
      h('b', null, total.novas + ' movimentos novos'), total.repetidas ? ' · ' + total.repetidas + ' já estavam importados' : '', h('br'),
      baixas + (baixas === 1 ? ' conta a pagar recebeu baixa' : ' contas a pagar receberam baixa'), ' · ', total.LANCADO + ' lançados (tarifas, receitas)', ' · ',
      total.TRANSFERENCIA + ' transferências', ' · ', total.IGNORADO + ' ignorados', h('br'),
      h('b', null, total.PENDENTE + ' para classificar'),
      vendas && (vendas.recebidas || vendas.provaveis) ? h('div', null, 'Soft Up: ' + vendas.recebidas + ' vendas achadas no extrato, ' + vendas.provaveis + ' prováveis para confirmar.') : null,
      erro ? h('div', { class: 'mensagem erro' }, total.erros + ' linha(s) com problema: ' + erro) : null,
      conferencia ? avisoConferencia(conferencia) : null));
    toast('Extrato importado.');
    depois();
  });
  limpar(area, h('div', { class: 'acao-aberta bloco' },
    h('p', null, h('b', null, lido.movimentos.length + ' movimentos'), (lido.periodoDe ? ' de ' + data(lido.periodoDe) + ' a ' + data(lido.periodoAte) : ''),
      ' · entradas ' + reais(entradas) + ' · saídas ' + reais(saidas), lido.banco ? ' · ' + lido.banco : ''),
    lido.contaFinal ? h('p', null, 'Conta do arquivo: ', h('b', null, 'final ' + lido.contaFinal), doFinal.length === 1 ? ' → ' + app.nomeEmpresa(doFinal[0].empresaId) + ' · ' + doFinal[0].apelido : '') : null,
    doFinal.length !== 1 ? h('p', { class: 'mensagem aviso' }, !lido.contaFinal ? 'O arquivo não traz o número da conta: escolha abaixo com cuidado.'
      : doFinal.length > 1 ? 'Há mais de uma conta cadastrada com final ' + lido.contaFinal + ' (' + doFinal.map((c) => app.nomeEmpresa(c.empresaId) + ' · ' + c.apelido).join(', ') + '). Escolha abaixo.'
        : 'Não achei conta de banco cadastrada com final ' + lido.contaFinal + '. Escolha abaixo (ou cadastre a conta em Empresas e contas bancárias).') : null,
    futuros ? h('p', { class: 'secundario pequeno' }, futuros + ' lançamento(s) com data futura (agendados) ficam de fora: importe de novo depois que acontecerem.') : null,
    deHoje.length ? h('div', { class: 'mensagem aviso' }, h('b', null, 'O arquivo traz ' + deHoje.length + ' movimento(s) de hoje. '),
      'Lançamentos do dia ainda podem mudar de descrição no banco e entrar duplicados depois. O mais seguro é importar só até ontem.',
      h('label', { class: 'check', style: { marginTop: '6px' } }, soAteOntem, 'Importar só até ontem (' + data(ontemIso()) + ')')) : null,
    lido.saldoBanco ? h('p', { class: 'secundario pequeno' }, 'Saldo informado pelo banco no arquivo: ' + reais(lido.saldoBanco.valorCentavos) + ' em ' + data(lido.saldoBanco.data) + '. Depois de importar, o sistema compara com o saldo dele.') : null,
    h('div', { class: 'grade-campos' }, h('label', { class: 'campo largo' }, 'Extrato da conta', conta)), avisoConta,
    h('div', { class: 'acoes', style: { marginTop: '10px' } }, botao), progresso, resultado));
}

/** Diálogo para classificar (ou reclassificar) um movimento. */
/** Últimas importações de extrato, com "Desfazer" para a que entrou na conta errada. */
async function telaImportacoes(depois) {
  let lista = [];
  try { lista = await api('extratos.listar', {}); } catch (e) { toast(e.message, { tipo: 'erro' }); return; }
  await dialogo((fechar) => {
    const corpo = h('div', { class: 'rolagem', style: { maxHeight: '55vh' } });
    const andamento = h('div', { class: 'mensagem aviso', hidden: true });
    const desenhar = () => limpar(corpo, !lista.length ? h('p', { class: 'vazio' }, 'Nenhuma importação ainda.') : h('table', { class: 'tabela' },
      h('thead', null, h('tr', null, ['Quando', 'Conta', 'Arquivo', 'Período', 'Linhas novas', ''].map((t) => h('th', null, t)))),
      h('tbody', null, lista.map((x) => h('tr', { class: x.desfeitoEm ? 'apagada' : '' },
        h('td', { class: 'num pequeno' }, new Date(x.importadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }), h('div', { class: 'secundario' }, x.importadoPor)),
        h('td', null, app.nomeEmpresa(x.empresaId), h('div', { class: 'secundario pequeno' }, contaNome(x.contaBancariaId))),
        h('td', { class: 'pequeno' }, x.arquivo), h('td', { class: 'num pequeno' }, x.periodoDe ? data(x.periodoDe) + ' a ' + data(x.periodoAte) : ''),
        h('td', { class: 'num' }, String(x.novas)),
        h('td', null, x.desfeitoEm ? h('span', { class: 'secundario pequeno' }, 'Desfeita por ' + x.desfeitoPor) : h('button', { class: 'discreto', onclick: async () => {
          const motivo = await pedirMotivo('Desfazer a importação "' + x.arquivo + '" (' + contaNome(x.contaBancariaId) + ')? Todas as linhas dela saem do sistema, e o que elas lançaram é desfeito. Depois importe o arquivo de novo na conta certa.', 'Desfazer importação', true);
          if (!motivo) return;
          // Em partes de 20 linhas, mostrando o andamento; linhas que não dá para tirar são puladas e listadas no fim.
          let total = 0; const falhas = []; const pular = [];
          limpar(andamento, 'Retirando linhas…'); andamento.hidden = false;
          try {
            for (let volta = 0; volta < 200; volta++) {
              const r = await api('extratos.desfazerImportacao', { extratoId: x.id, motivo, limite: 20, pular });
              total += r.excluidos;
              r.falhas.forEach((f) => { falhas.push(f); pular.push(f.id); });
              limpar(andamento, total + ' linhas retiradas' + (r.restantes ? ', faltam ' + r.restantes + '…' : '.'));
              if (!r.restantes) break;
            }
          } catch (e) { falhas.push({ linha: '', mensagem: e.message }); }
          limpar(andamento, h('b', null, total + ' linhas retiradas.'), falhas.length ? [' ' + falhas.length + ' não puderam sair:',
            h('ul', { style: { margin: '4px 0 0 18px' } }, falhas.slice(0, 20).map((f) => h('li', null, (f.linha ? f.linha + ': ' : '') + f.mensagem)))] : ' Agora importe o arquivo de novo na conta certa.');
          andamento.className = 'mensagem ' + (falhas.length ? 'erro' : 'ok');
          try { lista = await api('extratos.listar', {}); desenhar(); depois(); } catch (e) { /* lista fica como estava */ }
        } }, 'Desfazer')))))));
    desenhar();
    return [h('h2', null, 'Importações de extrato'),
      h('p', { class: 'secundario pequeno' }, 'Importou na conta errada? Desfaça aqui e importe o arquivo de novo escolhendo a conta certa.'),
      andamento, corpo, h('div', { class: 'acoes fim' }, h('button', { onclick: () => fechar() }, 'Fechar'))];
  }, { largo: true });
}

/**
 * Plataforma direto na lista: entrada para classificar vira receita de vendas (1.1) daquela plataforma;
 * entrada já lançada como receita só troca a plataforma.
 */
function seletorPlataforma(m, depois) {
  const lista = plataformasDa(m.empresaId);
  const pendente = m.situacao === 'PENDENTE';
  if (!lista.length || m.valorCentavos <= 0 || !(pendente || (m.situacao === 'LANCADO' && m.receitaId))) return null;
  const vendas = categoriaPorCodigo(m.empresaId, 'RECEITA', '1.1');
  if (pendente && !vendas) return null;
  const sel = h('select', { class: 'seletor-plataforma', 'aria-label': 'Plataforma', title: pendente ? 'Escolha a plataforma: vira receita de vendas' : 'Plataforma da receita' },
    opcoes(lista.map((p) => [p, p]), m.plataforma || '', pendente ? 'Plataforma ▾' : 'Sem plataforma'));
  sel.addEventListener('change', async () => {
    if (!sel.value) return;
    sel.disabled = true;
    try {
      if (pendente) await api('extratos.classificar', { movimentoId: m.id, versao: m.versao, acao: 'RECEITA', categoriaId: vendas.id, plataforma: sel.value });
      else await api('receitas.editar', { receitaId: m.receitaId, versao: m.receitaVersao, plataforma: sel.value });
      toast((pendente ? 'Receita de vendas · ' : 'Plataforma: ') + sel.value);
      depois();
    } catch (e) { toast(e.message, { tipo: 'erro' }); sel.disabled = false; sel.value = m.plataforma || ''; }
  });
  return h('div', { style: { marginTop: '4px' } }, sel);
}

/** Plataformas de venda (Configurações) — só para empresas da marca Genial Mix. */
function plataformasDa(empresaId) {
  const e = app.cad.empresas.find((x) => x.id === empresaId);
  return e && e.marca === 'genial-mix' ? (app.cad.plataformas || []) : [];
}
const categoriaPorCodigo = (empresaId, natureza, codigo) => app.categoriasDaEmpresa(empresaId, natureza).find((c) => c.codigo === codigo);

function classificar(m, depois) {
  const credito = m.valorCentavos > 0;
  return dialogo((fechar) => {
    const opcoesAcao = (credito
      ? [['RECEITA', 'Receita (venda ou outra entrada)'], ['APLICACAO', 'Resgate da aplicação (volta da conta aplicação)'], ['TRANSFERENCIA', 'Transferência de outra conta (do grupo, caixa, PF)'], ['IGNORAR', 'Ignorar (estorno, devolução...)']]
      : [['CONTA', 'Pagou conta(s) a pagar já lançada(s)'], ['FOLHA', 'Folha de pagamento (dar baixa no holerite)'], ['SABADO', 'Pagamento de sábado (folha, fora do holerite)'],
        ['DESPESA', 'Despesa paga (lançar agora)'], ['APLICACAO', 'Aplicação (foi para a conta aplicação)'], ['TRANSFERENCIA', 'Transferência para outra conta (do grupo, caixa, PF)'], ['IGNORAR', 'Ignorar (devolução...)']]);
    const temSugestao = (m.sugestoes && m.sugestoes.length) || (m.parecidas && m.parecidas.length);
    let acao = m.situacao === 'PENDENTE' ? (credito ? 'RECEITA' : (temSugestao ? 'CONTA' : 'DESPESA')) : opcoesAcao[0][0];
    const radios = h('div', { class: 'campo' }, opcoesAcao.map(([v, r]) => h('label', { class: 'check' },
      h('input', { type: 'radio', name: 'acao-mov', value: v, checked: v === acao, onchange: () => { acao = v; mostrar(); } }), r)));
    const cat = h('select', null, opcoesCategorias(m.empresaId, '', credito ? 'RECEITA' : 'DESPESA'));
    if (credito) { const vendas = categoriaPorCodigo(m.empresaId, 'RECEITA', '1.1'); if (vendas) cat.value = vendas.id; }
    const listaPlat = plataformasDa(m.empresaId);
    const plataforma = h('select', null, opcoes(listaPlat.map((p) => [p, p]), m.plataforma || '', 'Não informar'));
    const blocoPlataforma = listaPlat.length && credito ? h('label', { class: 'campo' }, 'Plataforma', plataforma) : null;

    // Contas a pagar: mesmo valor (marcar várias) ou valor parecido (juros/desconto: a conta fica com o valor pago)
    const marcadas = new Set();
    let ajustar = null;
    const somaSel = h('p', { class: 'pequeno' });
    const sugestoes = (m.sugestoes || []);
    const parecidas = (m.parecidas || []);
    const atualizarSoma = () => {
      const soma = sugestoes.filter((c) => marcadas.has(c.id)).reduce((s, c) => s + c.valorCentavos, 0);
      somaSel.textContent = 'Selecionadas: ' + reais(soma) + (soma === -m.valorCentavos ? ' (confere com o extrato)' : ' — o extrato tem ' + reais(-m.valorCentavos));
    };
    const linhaConta = (c) => h('span', null, h('b', null, c.fornecedorNome), ' · ' + c.rotulo + ' · vence ' + data(c.dataVencimento) + ' · ' + reais(c.valorCentavos), h('div', { class: 'secundario pequeno' }, c.descricao));
    const blocoConta = h('div', { class: 'campo' },
      sugestoes.length ? [h('span', null, 'Contas em aberto com esse valor'),
        sugestoes.map((c) => h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { e.target.checked ? marcadas.add(c.id) : marcadas.delete(c.id); ajustar = null; atualizarSoma(); } }), linhaConta(c))),
        somaSel] : null,
      parecidas.length ? [h('span', { style: { marginTop: '8px' } }, 'Valor diferente (pago com juros, multa ou desconto?)'),
        parecidas.map((c) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'parecida-' + m.id, onchange: () => { marcadas.clear(); ajustar = c; somaSel.textContent = 'A conta ' + c.rotulo + ' passa de ' + reais(c.valorCentavos) + ' para ' + reais(-m.valorCentavos) + ' (fica no histórico).'; } }), linhaConta(c)))] : null,
      !sugestoes.length && !parecidas.length ? h('p', { class: 'secundario pequeno' }, 'Nenhuma conta em aberto com esse valor. Se for um pagamento ainda não lançado, use "Despesa paga".') : null);

    // Folha: holerites em aberto, os do funcionário do Pix primeiro
    const holeritesSel = new Set();
    let holerites = null;
    const somaFolha = h('p', { class: 'pequeno' });
    const blocoFolha = h('div', { class: 'campo' });
    const atualizarFolha = () => {
      const soma = (holerites || []).filter((x) => holeritesSel.has(x.id)).reduce((s, x) => s + x.valorCentavos, 0);
      const pago = -m.valorCentavos;
      somaFolha.textContent = 'Marcados: ' + reais(soma) + (soma === pago ? ' (confere com o extrato)' : ' — o extrato tem ' + reais(pago) +
        (holeritesSel.size === 1 && soma ? '. Se o valor pago for diferente do holerite, ele fica com o valor pago (no histórico).' : ''));
    };
    const carregarHolerites = async () => {
      if (holerites) return;
      limpar(blocoFolha, h('p', { class: 'secundario pequeno' }, 'Buscando holerites…'));
      try { holerites = await api('extratos.holeritesAbertos', { movimentoId: m.id }); } catch (e) { limpar(blocoFolha, h('p', { class: 'mensagem erro' }, e.message)); return; }
      holerites.filter((x) => x.doPix && x.valorCentavos === -m.valorCentavos).slice(0, 1).forEach((x) => holeritesSel.add(x.id));
      limpar(blocoFolha, !holerites.length ? h('p', { class: 'secundario pequeno' }, 'Nenhum holerite em aberto desta empresa (até 45 dias). Importe os holerites em Contas a pagar → Importar holerites.') : [
        h('span', null, 'Holerites em aberto (o do funcionário do Pix aparece primeiro)'),
        h('div', { class: 'rolagem', style: { maxHeight: '220px' } }, holerites.map((x) => h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: holeritesSel.has(x.id), onchange: (e) => { e.target.checked ? holeritesSel.add(x.id) : holeritesSel.delete(x.id); atualizarFolha(); } }),
          h('span', null, h('b', null, x.funcionario), x.doPix ? ' ✓' : '', ' · ' + x.descricao + ' · ' + reais(x.valorCentavos), h('div', { class: 'secundario pequeno' }, x.rotulo + ' · vence ' + data(x.dataVencimento)))))),
        somaFolha]);
      atualizarFolha();
    };

    const blocoCat = h('label', { class: 'campo' }, 'Categoria', cat);
    const outras = app.cad.contasBancarias.filter((c) => c.ativo && c.id !== m.contaBancariaId && c.tipo !== 'APLICACAO');
    const destino = h('select', null, opcoes(outras.map((c) => [c.id, app.nomeEmpresa(c.empresaId) + ' · ' + c.apelido]), '', 'Conta fora do sistema (só marcar)'));
    const blocoDestino = h('label', { class: 'campo' }, credito ? 'Veio de qual conta' : 'Foi para qual conta', h('span', { class: 'dica' }, 'Escolha a conta para o saldo dela também mudar.'), destino);
    const venda = h('input', { maxlength: 20, inputmode: 'numeric', placeholder: 'Ex.: 12345', value: m.vendaNumero || '' });
    const blocoVenda = credito ? h('label', { class: 'campo' }, 'Nº da venda no Soft Up', h('span', { class: 'dica' }, 'Opcional. Liga esta entrada à venda (e marca a venda como recebida).'), venda) : null;
    const textoPadrao = m.documento || m.contraparte || m.historico.replace(/\d{6,}.*$/, '').trim();
    const sempre = h('input', { type: 'checkbox' });
    const textoRegra = h('input', { value: textoPadrao.slice(0, 80), maxlength: 80 });
    const aplicarOutros = h('input', { type: 'checkbox', checked: true });
    const blocoRegra = h('div', { class: 'campo' }, h('label', { class: 'check' }, sempre, 'Sempre classificar assim quando o extrato tiver o texto:'), textoRegra,
      h('label', { class: 'check pequeno' }, aplicarOutros, 'Aplicar também aos outros "para classificar" iguais'));
    // A observação que já estava no movimento continua (dá para editar aqui).
    const obs = h('input', { maxlength: 300, placeholder: 'Opcional', value: m.observacao || '' });
    const erro = h('p', { class: 'mensagem erro', hidden: true });
    const folhaSabado = categoriaPorCodigo(m.empresaId, 'DESPESA', '3.18') || categoriaPorCodigo(m.empresaId, 'DESPESA', '4.1');
    const mostrar = () => {
      blocoConta.hidden = acao !== 'CONTA';
      blocoFolha.hidden = acao !== 'FOLHA';
      if (acao === 'FOLHA') carregarHolerites();
      if (acao === 'SABADO' && folhaSabado) cat.value = folhaSabado.id;
      blocoCat.hidden = !['DESPESA', 'RECEITA', 'SABADO'].includes(acao);
      if (blocoPlataforma) blocoPlataforma.hidden = acao !== 'RECEITA';
      blocoDestino.hidden = acao !== 'TRANSFERENCIA';
      if (blocoVenda) blocoVenda.hidden = acao !== 'RECEITA';
      blocoRegra.hidden = acao === 'CONTA' || acao === 'FOLHA';
    };
    mostrar();
    const botao = h('button', { class: 'primario' }, 'Salvar');
    botao.onclick = () => comBotao(botao, async () => {
      erro.hidden = true;
      const real = acao === 'FOLHA' ? 'CONTA' : acao === 'SABADO' ? 'DESPESA' : acao;
      const dados = { movimentoId: m.id, versao: m.versao, acao: real, observacao: obs.value.trim() || (acao === 'SABADO' ? 'Pagamento de sábado' : '') };
      if (acao === 'CONTA') {
        if (ajustar) { dados.contaIds = [ajustar.id]; dados.ajustarValor = true; } else dados.contaIds = [...marcadas];
      }
      if (acao === 'FOLHA') {
        dados.contaIds = [...holeritesSel];
        if (!dados.contaIds.length) { erro.textContent = 'Marque o(s) holerite(s) deste pagamento.'; erro.hidden = false; return; }
        if (dados.contaIds.length === 1) dados.ajustarValor = true;
      }
      if (['DESPESA', 'RECEITA', 'SABADO'].includes(acao)) dados.categoriaId = cat.value;
      if (acao === 'RECEITA' && blocoPlataforma && plataforma.value) dados.plataforma = plataforma.value;
      if (acao === 'TRANSFERENCIA' && destino.value) dados.contaDestinoId = destino.value;
      if (sempre.checked && real !== 'CONTA') dados.regra = { texto: textoRegra.value.trim(), aplicarAosPendentes: aplicarOutros.checked };
      try {
        const r = await api('extratos.classificar', dados);
        let avisoVenda = '';
        if (blocoVenda && acao === 'RECEITA' && venda.value.trim() && venda.value.trim() !== (m.vendaNumero || '')) {
          try { await api('vendas.vincular', { movimentoId: m.id, numero: venda.value.trim() }); avisoVenda = ' Ligado à venda nº ' + venda.value.trim() + '.'; } catch (e2) { avisoVenda = ' Venda não ligada: ' + e2.message; }
        }
        fechar(true);
        toast('Movimento classificado.' + avisoVenda + (r.outrosClassificados ? ' Mais ' + r.outrosClassificados + ' iguais classificados pela regra.' : ''), avisoVenda.includes('não ligada') ? { tipo: 'erro', duracao: 10000 } : undefined);
        depois();
      } catch (e) { erro.textContent = e.message; erro.hidden = false; }
    });
    return [h('h2', null, (credito ? 'Entrada de ' : 'Saída de ') + reais(Math.abs(m.valorCentavos))),
      h('p', null, data(m.data) + ' · ' + contaNome(m.contaBancariaId)), h('p', { class: 'secundario' }, m.historico + (m.contraparte ? ' · ' + m.contraparte : '')),
      m.situacao !== 'PENDENTE' ? (avisoDesfazer(m) || h('p', { class: 'mensagem aviso' }, 'Hoje está como "' + SITUACAO[m.situacao].nome + '". Ao mudar, o lançamento anterior é cancelado (fica no histórico).')) : null,
      radios, blocoConta, blocoFolha, blocoCat, blocoPlataforma, blocoDestino, blocoVenda, blocoRegra, h('label', { class: 'campo' }, 'Observação', obs), erro,
      h('div', { class: 'acoes fim' }, h('button', { onclick: () => fechar(false) }, 'Voltar'), botao)];
  });
}

/** Mesma classificação para vários movimentos selecionados (em partes de 15). */
async function classificarSelecionados(lista, depois) {
  const empresas = [...new Set(lista.map((m) => m.empresaId))];
  if (empresas.length > 1) { toast('Selecione movimentos de uma empresa só (as categorias mudam de uma para outra).', { tipo: 'erro', duracao: 8000 }); return; }
  const empresaId = empresas[0];
  const creditos = lista.filter((m) => m.valorCentavos > 0).length;
  if (creditos && creditos !== lista.length) { toast('Selecione só entradas ou só saídas.', { tipo: 'erro', duracao: 8000 }); return; }
  const credito = creditos > 0;
  await dialogo((fechar) => {
    const opcoesAcao = credito
      ? [['RECEITA', 'Receita'], ['TRANSFERENCIA', 'Transferência de outra conta'], ['APLICACAO', 'Resgate da aplicação'], ['IGNORAR', 'Ignorar']]
      : [['DESPESA', 'Despesa paga'], ['SABADO', 'Pagamento de sábado (folha)'], ['TRANSFERENCIA', 'Transferência para outra conta'], ['APLICACAO', 'Aplicação'], ['IGNORAR', 'Ignorar']];
    let acao = opcoesAcao[0][0];
    const cat = h('select', null, opcoesCategorias(empresaId, '', credito ? 'RECEITA' : 'DESPESA'));
    if (credito) { const v = categoriaPorCodigo(empresaId, 'RECEITA', '1.1'); if (v) cat.value = v.id; }
    const listaPlat = plataformasDa(empresaId);
    const plataforma = h('select', null, opcoes(listaPlat.map((p) => [p, p]), '', 'Não informar'));
    const blocoPlat = listaPlat.length && credito ? h('label', { class: 'campo' }, 'Plataforma', plataforma) : null;
    const blocoCat = h('label', { class: 'campo' }, 'Categoria', cat);
    const outras = app.cad.contasBancarias.filter((c) => c.ativo && c.tipo !== 'APLICACAO' && !lista.some((m) => m.contaBancariaId === c.id));
    const destino = h('select', null, opcoes(outras.map((c) => [c.id, app.nomeEmpresa(c.empresaId) + ' · ' + c.apelido]), '', 'Conta fora do sistema (só marcar)'));
    const blocoDestino = h('label', { class: 'campo' }, 'Outra conta', destino);
    const obs = h('input', { maxlength: 300, placeholder: 'Opcional: só substitui a observação de quem não tem' });
    const andamento = h('div', { class: 'mensagem aviso', hidden: true });
    const folhaSabado = categoriaPorCodigo(empresaId, 'DESPESA', '3.18') || categoriaPorCodigo(empresaId, 'DESPESA', '4.1');
    const mostrar = () => {
      blocoCat.hidden = !['DESPESA', 'RECEITA', 'SABADO'].includes(acao);
      if (acao === 'SABADO' && folhaSabado) cat.value = folhaSabado.id;
      if (blocoPlat) blocoPlat.hidden = acao !== 'RECEITA';
      blocoDestino.hidden = acao !== 'TRANSFERENCIA';
    };
    const radios = h('div', { class: 'campo' }, opcoesAcao.map(([v, r]) => h('label', { class: 'check' },
      h('input', { type: 'radio', name: 'acao-lote', checked: v === acao, onchange: () => { acao = v; mostrar(); } }), r)));
    mostrar();
    const botao = h('button', { class: 'primario' }, 'Classificar ' + lista.length);
    botao.onclick = () => comBotao(botao, async () => {
      const real = acao === 'SABADO' ? 'DESPESA' : acao;
      const base = { acao: real };
      if (['DESPESA', 'RECEITA', 'SABADO'].includes(acao)) base.categoriaId = cat.value;
      if (acao === 'RECEITA' && blocoPlat && plataforma.value) base.plataforma = plataforma.value;
      if (acao === 'TRANSFERENCIA' && destino.value) base.contaDestinoId = destino.value;
      let feitos = 0; const falhas = [];
      andamento.hidden = false;
      for (let i = 0; i < lista.length; i += 15) {
        const parte = lista.slice(i, i + 15);
        limpar(andamento, 'Classificando ' + Math.min(i + 15, lista.length) + ' de ' + lista.length + '…');
        const dados = Object.assign({ movimentoIds: parte.map((m) => m.id) }, base);
        // Observação: só muda se ela digitou algo; quem já tinha mantém a sua.
        const comObs = obs.value.trim();
        try {
          if (comObs) {
            const semNota = parte.filter((m) => !m.observacao).map((m) => m.id);
            const comNota = parte.filter((m) => m.observacao).map((m) => m.id);
            if (semNota.length) { const r = await api('extratos.classificarLote', Object.assign({}, dados, { movimentoIds: semNota, observacao: comObs })); feitos += r.classificados; falhas.push(...r.falhas); }
            if (comNota.length) { const r = await api('extratos.classificarLote', Object.assign({}, dados, { movimentoIds: comNota })); feitos += r.classificados; falhas.push(...r.falhas); }
          } else {
            const r = await api('extratos.classificarLote', dados); feitos += r.classificados; falhas.push(...r.falhas);
          }
        } catch (e) { falhas.push({ linha: '', mensagem: e.message }); break; }
      }
      if (!falhas.length) { fechar(true); toast(feitos + ' movimentos classificados.'); depois(); return; }
      andamento.className = 'mensagem erro';
      limpar(andamento, h('b', null, feitos + ' classificados, ' + falhas.length + ' não:'),
        h('ul', { style: { margin: '4px 0 0 18px' } }, falhas.slice(0, 15).map((f) => h('li', null, (f.linha ? f.linha + ': ' : '') + f.mensagem))));
      depois();
    });
    const total = lista.reduce((s, m) => s + m.valorCentavos, 0);
    return [h('h2', null, 'Classificar ' + lista.length + ' movimentos · ' + reais(Math.abs(total))),
      h('p', { class: 'secundario pequeno' }, app.nomeEmpresa(empresaId) + ' · ' + (credito ? 'entradas' : 'saídas') + '. Para dar baixa em contas a pagar ou holerites, classifique um a um.'),
      radios, blocoCat, blocoPlat, blocoDestino, h('label', { class: 'campo' }, 'Observação', obs), andamento,
      h('div', { class: 'acoes fim' }, h('button', { onclick: () => fechar(false) }, 'Fechar'), botao)];
  });
}

async function telaRegras() {
  let regras;
  try { regras = await api('extratos.regras', {}); } catch (e) { toast(e.message, { tipo: 'erro' }); return; }
  const ACAO = { DESPESA: 'Despesa paga', RECEITA: 'Receita', TRANSFERENCIA: 'Transferência', APLICACAO: 'Aplicação / resgate', IGNORAR: 'Ignorar' };
  const NAT = { CREDITO: 'entradas', DEBITO: 'saídas', AMBOS: 'entradas e saídas' };
  return dialogo((fechar) => {
    const tabela = h('div', { class: 'rolagem' });
    const desenhar = () => limpar(tabela, h('table', { class: 'tabela' },
      h('thead', null, h('tr', null, ['Quando o extrato tiver', 'Em', 'Classificar como', 'Empresa', ''].map((t) => h('th', null, t)))),
      h('tbody', null, regras.map((r) => h('tr', null, h('td', null, h('b', null, r.texto)), h('td', { class: 'pequeno' }, NAT[r.natureza]),
        h('td', null, ACAO[r.acao] + (r.acao === 'TRANSFERENCIA' ? (r.categoriaId === 'CAIXA' ? ' · para o caixa da empresa' : r.categoriaId ? ' · ' + contaNome(r.categoriaId) : '') : r.categoriaId ? ' · ' + nomeCategoria(r.categoriaId) : '')), h('td', { class: 'pequeno' }, r.empresaId ? app.nomeEmpresa(r.empresaId) : 'Todas'),
        h('td', null, h('button', { class: 'discreto', onclick: async (e) => {
          await comBotao(e.target, async () => {
            try { await api('extratos.desativarRegra', { regraId: r.id, versao: r.versao }); regras = regras.filter((x) => x.id !== r.id); desenhar(); toast('Regra desativada.'); } catch (err) { toast(err.message, { tipo: 'erro' }); }
          });
        } }, 'Desativar')))))));
    desenhar();
    return [h('h2', null, 'Regras automáticas do extrato'),
      h('p', { class: 'secundario pequeno' }, 'Valem para os próximos extratos. Para criar uma, classifique um movimento e marque "Sempre classificar assim". Antes das regras, o sistema sempre tenta dar baixa numa conta a pagar com o mesmo valor.'),
      tabela, h('div', { class: 'acoes fim' }, h('button', { onclick: () => fechar() }, 'Fechar'))];
  });
}

// ---------------------------------------------------------------------------
// Vendas do Soft Up
// ---------------------------------------------------------------------------

async function telaVendas({ subtitulo }) {
  const fin = app.tem('FINANCEIRO');
  const genial = app.cad.empresas.find((e) => e.marca === 'genial-mix');
  subtitulo('Relatório de contas a receber do Soft Up cruzado com as entradas dos extratos (vencimento 1 mês antes do que o Soft Up mostra, 5 dias para mais ou para menos, mesmo valor).');
  const f = {
    situacao: h('select', null, opcoes(Object.entries(VENDA).map(([k, v]) => [k, v.nome]), '', 'Todas')),
    busca: h('input', { type: 'search', placeholder: 'Nº da venda, cliente, vendedor ou valor' }),
    de: h('input', { type: 'date' }), ate: h('input', { type: 'date' }),
  };
  const fixoVendas = fixarFiltros('vendas', f);
  const resumo = h('div', { class: 'resumo' });
  const lista = h('div', { class: 'bloco rolagem' });
  let itens = [];
  const carregarSeq = {};
  const carregar = async () => {
    const minha = (carregarSeq.n = (carregarSeq.n || 0) + 1);
    const r = await api('vendas.listar', { empresaId: genial ? genial.id : undefined, situacao: f.situacao.value || undefined,
      busca: f.busca.value.trim() || undefined, de: f.de.value || undefined, ate: f.ate.value || undefined });
    if (minha !== carregarSeq.n) return; // chegou uma busca mais nova
    itens = r.itens;
    limpar(resumo, Object.entries(VENDA).filter(([k]) => r.resumoPorSituacao[k]).map(([k, v]) => h('button', { class: 'discreto', onclick: () => { f.situacao.value = k; carregar(); } },
      etiqueta(v.curto, v.cor), ' ', h('b', null, r.resumoPorSituacao[k].quantidade), ' · ' + reais(r.resumoPorSituacao[k].valorCentavos))));
    limpar(lista, !itens.length ? h('div', { class: 'vazio' }, 'Nenhuma venda com esses filtros.' + (fin ? ' Importe o relatório do Soft Up acima.' : '')) : h('table', { class: 'tabela' },
      h('thead', null, h('tr', null, ['Venda', 'Cliente', 'Vencimento', 'Valor', 'Situação', 'Pagamento no extrato', ''].map((t, i) => h('th', { class: i === 3 ? 'direita' : '' }, t)))),
      h('tbody', null, itens.map((v) => h('tr', null,
        h('td', { class: 'num' }, v.numero), h('td', null, v.cliente, v.vendedor ? h('div', { class: 'secundario pequeno' }, 'Vendedor: ' + v.vendedor) : null),
        h('td', { class: 'num' }, data(v.vencimento), h('div', { class: 'secundario pequeno' }, 'Soft Up: ' + data(v.vencimentoSoftup))),
        h('td', { class: 'direita num' }, reais(v.devidoCentavos)),
        h('td', null, etiqueta(VENDA[v.situacao].curto, VENDA[v.situacao].cor), v.confirmadoPor ? h('div', { class: 'secundario pequeno' }, 'por ' + v.confirmadoPor) : null),
        h('td', { class: 'pequeno' }, v.movimento ? [data(v.movimento.data) + ' · ' + reais(v.movimento.valorCentavos), h('div', null, v.movimento.contraparte || v.movimento.historico), h('div', { class: 'secundario' }, contaNome(v.movimento.contaBancariaId))] : '—'),
        h('td', null, fin && v.situacao === 'PROVAVEL' ? h('div', { class: 'acoes' },
          (v.candidatos || []).length > 1
            ? h('button', { class: 'primario', onclick: () => escolherCandidato(v) }, 'Escolher (' + v.candidatos.length + ')')
            : h('button', { class: 'primario sucesso', onclick: (e) => confirmar(v, true, e.currentTarget) }, 'É esta'),
          h('button', { class: 'discreto', onclick: (e) => confirmar(v, false, e.currentTarget) }, 'Não é')) : null))))));
  };
  const escolherCandidato = (v) => dialogo((fechar) => {
    let escolhido = v.movimento ? v.movimento.id : '';
    const erro = h('p', { class: 'mensagem erro', hidden: true });
    const botao = h('button', { class: 'primario sucesso' }, 'Confirmar esta entrada');
    botao.onclick = () => comBotao(botao, async () => {
      try { await api('vendas.confirmar', { vendaId: v.id, versao: v.versao, confirmar: true, movimentoId: escolhido }); fechar(true); toast('Venda marcada como recebida.'); carregar(); } catch (e) { erro.textContent = e.message; erro.hidden = false; }
    });
    return [h('h2', null, 'Venda nº ' + v.numero + ' · ' + v.cliente + ' · ' + reais(v.devidoCentavos)),
      h('p', { class: 'secundario pequeno' }, 'Entradas com o mesmo valor, mas o nome no banco não bate exatamente com o cliente. Escolha a que é desta venda.'),
      h('div', { class: 'campo' }, v.candidatos.map((x) => h('label', { class: 'check' },
        h('input', { type: 'radio', name: 'cand-' + v.id, checked: x.id === escolhido, onchange: () => { escolhido = x.id; } }),
        h('span', null, h('b', null, x.contraparte || x.historico), ' · ' + data(x.data) + ' · ' + reais(x.valorCentavos), h('div', { class: 'secundario pequeno' }, contaNome(x.contaBancariaId) + (x.contraparte ? ' · ' + x.historico : '')))))),
      erro, h('div', { class: 'acoes fim' }, h('button', { onclick: () => fechar(false) }, 'Voltar'), botao)];
  });
  const confirmar = (v, sim, botao) => comBotao(botao, async () => {
    try { await api('vendas.confirmar', { vendaId: v.id, versao: v.versao, confirmar: sim }); toast(sim ? 'Venda marcada como recebida.' : 'Ok, a venda continua em aberto.'); carregar(); } catch (e) { toast(e.message, { tipo: 'erro' }); }
  });
  let espera;
  Object.values(f).forEach((el) => el.addEventListener(el.type === 'search' ? 'input' : 'change', () => { clearTimeout(espera); espera = setTimeout(carregar, el.type === 'search' ? 350 : 0); }));
  const exportar = h('button', { onclick: () => exportarPlanilha('soft-up-' + hojeIso(), ['Venda', 'Cliente', 'Vendedor', 'Vencimento (ajustado)', 'Vencimento no Soft Up', 'Valor devido (R$)', 'Situação', 'Data no extrato', 'Quem pagou', 'Conta'],
    itens.map((v) => [v.numero, v.cliente, v.vendedor, data(v.vencimento), data(v.vencimentoSoftup), reaisPlanilha(v.devidoCentavos), VENDA[v.situacao].nome,
      v.movimento ? data(v.movimento.data) : '', v.movimento ? v.movimento.contraparte : '', v.movimento ? contaNome(v.movimento.contaBancariaId) : ''])) }, 'Exportar (Excel ou PDF)');
  await carregar();
  return [
    fin && genial ? blocoImportarSoftUp(genial, carregar) : null,
    h('div', { class: 'bloco filtros' },
      h('label', { class: 'campo busca' }, 'Buscar', f.busca), h('label', { class: 'campo' }, 'Situação', f.situacao),
      h('label', { class: 'campo' }, 'Vencimento de', f.de), h('label', { class: 'campo' }, 'até', f.ate),
      h('div', { class: 'acoes', style: { alignSelf: 'end' } }, h('button', { class: 'primario', onclick: () => carregar() }, 'Filtrar'),
        h('button', { class: 'discreto', onclick: () => { fixoVendas.limpar(); carregar(); } }, 'Limpar filtros'), exportar)),
    resumo, lista,
  ];
}

function blocoImportarSoftUp(genial, depois) {
  const arquivo = h('input', { type: 'file', accept: '.xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel' });
  const area = h('div');
  arquivo.addEventListener('change', async () => {
    const arq = arquivo.files[0];
    if (!arq) return;
    limpar(area, h('p', { class: 'secundario' }, 'Lendo o relatório…'));
    let lido;
    try { lido = lerSoftUp(await lerPlanilha(arq)); } catch (e) { limpar(area, h('p', { class: 'mensagem erro' }, e.message)); return; }
    const total = lido.vendas.reduce((s, v) => s + v.devidoCentavos, 0);
    const datas = lido.vendas.map((v) => menosUmMes(v.vencimentoSoftup)).sort();
    const completo = h('input', { type: 'checkbox', checked: true });
    const progresso = h('p', { class: 'secundario pequeno' });
    const botao = h('button', { class: 'primario sucesso' }, 'Importar ' + lido.vendas.length + ' vendas');
    botao.onclick = () => comBotao(botao, async () => {
      let importacaoId; let ultimo = null; const erros = [];
      try {
        for (let i = 0; i < lido.vendas.length; i += LOTE_VENDAS) {
          progresso.textContent = 'Importando ' + Math.min(i + LOTE_VENDAS, lido.vendas.length) + ' de ' + lido.vendas.length + '…';
          ultimo = await api('vendas.importar', { empresaId: genial.id, arquivo: arq.name.slice(0, 120), importacaoId,
            ultimo: completo.checked ? i + LOTE_VENDAS >= lido.vendas.length : false,
            itens: lido.vendas.slice(i, i + LOTE_VENDAS).map((v) => ({ numero: v.numero, cliente: v.cliente, vendedor: v.vendedor, categoria: v.categoria,
              vencimentoSoftup: v.vencimentoSoftup, valorCentavos: v.valorCentavos, devidoCentavos: v.devidoCentavos })) });
          importacaoId = ultimo.importacaoId;
          ultimo.resultados.filter((x) => x.situacao === 'erro').forEach((x) => erros.push('venda ' + lido.vendas[i + x.linha].numero + ': ' + x.mensagem));
        }
      } catch (e) { toast(e.message, { tipo: 'erro', duracao: 12000 }); return; }
      progresso.textContent = '';
      const c = ultimo.cruzamento;
      limpar(area, h('p', { class: 'mensagem aviso' }, 'Relatório importado.',
        c ? ' ' + c.recebidas + ' vendas achadas no extrato (falta baixar no Soft Up) e ' + c.provaveis + ' prováveis para você confirmar.' : '',
        ultimo.contagem.baixadasNoSoftUp ? ' ' + ultimo.contagem.baixadasNoSoftUp + ' vendas saíram do relatório (já baixadas no Soft Up).' : '',
        erros.length ? h('div', { class: 'mensagem erro' }, erros.length + ' linha(s) com problema: ' + erros[0]) : null));
      arquivo.value = '';
      depois();
    });
    limpar(area, h('div', { class: 'acao-aberta bloco' },
      h('p', null, h('b', null, lido.vendas.length + ' vendas em aberto'), ' · ' + reais(total), ' · vencimentos (já com 1 mês a menos) de ' + data(datas[0]) + ' a ' + data(datas[datas.length - 1])),
      lido.ignoradas ? h('p', { class: 'secundario pequeno' }, lido.ignoradas + ' já baixada(s) no Soft Up ficaram de fora.') : null,
      h('label', { class: 'check' }, completo, 'Este relatório tem TODAS as vendas em aberto (as que sumiram dele foram baixadas no Soft Up)'),
      h('div', { class: 'acoes', style: { marginTop: '10px' } }, botao), progresso));
  });
  return h('section', { class: 'bloco' }, h('h2', null, 'Importar relatório do Soft Up'),
    h('div', { class: 'grade-campos' }, h('label', { class: 'campo largo' }, 'Relatório de contas a receber (Excel)',
      h('span', { class: 'dica' }, 'No Soft Up: Financeiro → movimento financeiro → exportar em Excel, com as vendas não baixadas. Importe sempre o relatório mais novo.'), arquivo)),
    area);
}

// ---------------------------------------------------------------------------
// Holerites
// ---------------------------------------------------------------------------

const TIPO_HOLERITE = { ADIANTAMENTO: 'Adiantamento (quinzena)', FOLHA: 'Salário (folha)', DECIMO_1: '13º - 1ª parcela', DECIMO_2: '13º - 2ª parcela', FERIAS: 'Férias' };
const cnpjTexto = (d) => (d && d.length === 14 ? d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5') : d || '');

export async function telaHolerites({ subtitulo }) {
  subtitulo('Envie os holerites em PDF do escritório: cada funcionário vira um pagamento "Lançado" no nome dele, com o valor líquido. Adiantamento no dia 20, salário no 5º dia útil.');
  const empresas = app.cad.empresas.filter((e) => e.ativo);
  const empresa = h('select', null, opcoes(empresas.map((e) => [e.id, e.nome]), empresas.length === 1 ? empresas[0].id : '', empresas.length === 1 ? undefined : 'Escolha'));
  const arquivo = h('input', { type: 'file', multiple: true, accept: 'application/pdf,.pdf' });
  const area = h('div');
  let linhas = [];

  arquivo.addEventListener('change', async () => {
    const arquivos = [...arquivo.files];
    if (!arquivos.length) return;
    limpar(area, h('p', { class: 'secundario' }, 'Lendo os holerites…'));
    const itens = []; const semTexto = [];
    try {
      for (const arq of arquivos) {
        const paginas = await lerTextoPdf(arq);
        const r = lerHolerites(paginas);
        if (!r.itens.length && r.paginasSemTexto) semTexto.push(arq.name);
        r.itens.forEach((x) => itens.push(Object.assign(x, { arquivo: arq.name })));
      }
    } catch (e) { limpar(area, h('p', { class: 'mensagem erro' }, 'Não consegui ler o PDF: ' + e.message)); return; }
    if (!empresa.value) {
      const porCnpj = empresas.find((e) => itens.some((x) => x.cnpj && String(e.cnpj || '').replace(/\D/g, '') === x.cnpj));
      if (porCnpj) empresa.value = porCnpj.id;
    }
    linhas = itens.map((x) => {
      const valor = campoValor(); valor.centavos = x.valorCentavos;
      return { x, incluir: h('input', { type: 'checkbox', checked: !!x.valorCentavos }), nome: h('input', { value: x.nome, maxlength: 120, style: { minWidth: '260px' } }),
        tipo: h('select', null, opcoes(Object.entries(TIPO_HOLERITE), x.tipo)), valor, venc: h('input', { type: 'date', value: x.dataVencimento }) };
    });
    linhas.forEach((l) => l.tipo.addEventListener('change', () => { l.venc.value = vencimentoDoHolerite(l.tipo.value, l.x.competencia) || l.venc.value; }));
    desenhar(semTexto);
  });

  const desenhar = (semTexto) => {
    const total = () => linhas.filter((l) => l.incluir.checked).reduce((s, l) => s + (l.valor.centavos || 0), 0);
    const totalEl = h('b');
    const atualizar = () => { totalEl.textContent = linhas.filter((l) => l.incluir.checked).length + ' pagamentos · ' + reais(total()); };
    linhas.forEach((l) => { l.incluir.onchange = atualizar; l.valor.oninput = atualizar; });
    const resultado = h('div');
    const botao = h('button', { class: 'primario sucesso' }, 'Lançar pagamentos');
    const enviar = async (simular) => {
      const sel = linhas.filter((l) => l.incluir.checked);
      if (!empresa.value) throw new Error('Escolha a empresa.');
      if (sel.some((l) => !l.valor.centavos || !l.venc.value)) throw new Error('Confira valor e data de todos os marcados.');
      const r = await api('contas.importarHolerites', { empresaId: empresa.value, simular, arquivo: [...new Set(sel.map((l) => l.x.arquivo))].join(', ').slice(0, 120),
        itens: sel.map((l) => ({ codigo: l.x.codigo || l.nome.value.slice(0, 20), nome: l.nome.value.trim(), tipo: l.tipo.value, competencia: l.x.competencia,
          valorCentavos: l.valor.centavos, dataVencimento: l.venc.value, cnpj: l.x.cnpj || undefined })) });
      return { sel, r };
    };
    botao.onclick = () => comBotao(botao, async () => {
      try {
        const previa = await enviar(true);
        const repetidas = previa.r.resultados.filter((x) => x.situacao === 'repetida').length;
        const erros = previa.r.resultados.filter((x) => x.situacao === 'erro');
        if (erros.length) throw new Error(erros[0].mensagem);
        if (repetidas && !(await dialogo((fechar) => [h('h2', null, repetidas + ' já lançado(s)'), h('p', null, 'Esses funcionários já têm o pagamento deste mês lançado e serão pulados.'),
          h('div', { class: 'acoes fim' }, h('button', { onclick: () => fechar(false) }, 'Voltar'), h('button', { class: 'primario', onclick: () => fechar(true) }, 'Lançar os outros'))]))) return;
        const { r } = await enviar(false);
        const criadas = r.resultados.filter((x) => x.situacao === 'criada').length;
        limpar(resultado, h('p', { class: 'mensagem aviso' }, criadas + ' pagamentos lançados (categoria Folha de pagamento). Eles estão em Contas a pagar como "Lançada": suba para aprovação quando agendar no banco. Quando o débito de salários aparecer no extrato, a baixa é automática.'),
          h('div', { class: 'acoes' }, h('button', { class: 'primario', onclick: () => app.navegar('contas') }, 'Ver em Contas a pagar')));
        toast(criadas + ' pagamentos lançados.');
        app.atualizarContadores();
      } catch (e) { toast(e.message, { tipo: 'erro', duracao: 10000 }); }
    });
    const empresaSel = app.empresa(empresa.value);
    const cnpjsDiferentes = empresaSel && empresaSel.cnpj && linhas.some((l) => l.x.cnpj && l.x.cnpj !== String(empresaSel.cnpj).replace(/\D/g, ''));
    limpar(area,
      semTexto.length ? h('p', { class: 'mensagem erro' }, 'Estes PDFs são imagem (foram impressos ou escaneados) e não dá para ler o texto: ' + semTexto.join(', ') + '. Peça ao escritório o PDF original, que sai direto do sistema deles.') : null,
      !linhas.length && !semTexto.length ? h('p', { class: 'mensagem erro' }, 'Não encontrei holerites neste PDF.') : null,
      linhas.length ? h('section', { class: 'bloco' },
        h('p', null, totalEl, ' · confira antes de lançar. A 2ª via de cada recibo é ignorada.'),
        cnpjsDiferentes ? h('p', { class: 'mensagem aviso' }, 'O CNPJ de algum holerite é diferente do CNPJ cadastrado da empresa escolhida. Na Genial Mix isso é normal (L.G.A, LFD e Pedro); nas outras, confira a empresa.') : null,
        h('div', { class: 'rolagem' }, h('table', { class: 'tabela' },
          h('thead', null, h('tr', null, ['', 'Funcionário', 'Tipo', 'Competência', 'CNPJ', 'Valor líquido', 'Pagar em'].map((t) => h('th', null, t)))),
          h('tbody', null, linhas.map((l) => h('tr', null, h('td', null, l.incluir), h('td', null, l.nome, h('div', { class: 'secundario pequeno' }, 'cód. ' + l.x.codigo)),
            h('td', null, l.tipo), h('td', { class: 'num' }, l.x.competencia.split('-').reverse().join('/')), h('td', { class: 'pequeno num' }, cnpjTexto(l.x.cnpj)),
            h('td', null, l.valor), h('td', null, l.venc)))))),
        h('div', { class: 'acoes', style: { marginTop: '12px' } }, botao), resultado) : null);
    atualizar();
  };

  return [
    h('div', { class: 'acoes' }, h('button', { class: 'discreto', onclick: () => app.navegar('contas') }, '← Voltar para Contas a pagar')),
    h('section', { class: 'bloco' }, h('div', { class: 'grade-campos' },
      h('label', { class: 'campo' }, 'Empresa', empresa),
      h('label', { class: 'campo largo' }, 'Holerites (PDF)', h('span', { class: 'dica' }, 'Pode escolher vários arquivos de uma vez (adiantamento, folha, 13º). Datas e valores podem ser ajustados antes de lançar.'), arquivo))),
    area,
  ];
}
