/**
 * telas-financeiro.js — Receitas (entradas pelo extrato), recebido pelo dono, contas recorrentes e fornecedores.
 */
import { api } from './api.js';
import { app } from './app.js';
import { h, limpar, reais, data, hojeIso, toast, dialogo, pedirMotivo, comBotao, campoValor, opcoes, exportarPlanilha, reaisPlanilha, buscaLocal, bateBusca, fixarFiltros } from './ui.js';

const primeiroDoMes = () => hojeIso().slice(0, 8) + '01';

// ---------------------------------------------------------------------------
// Receitas
// ---------------------------------------------------------------------------

export async function telaReceitas({ subtitulo }) {
  const fin = app.tem('FINANCEIRO');
  const filtro = {
    empresa: h('select', null, opcoes(app.cad.empresas.map((e) => [e.id, e.nome]), '', 'Todas')),
    de: h('input', { type: 'date', value: primeiroDoMes() }),
    ate: h('input', { type: 'date', value: hojeIso() }),
    canceladas: h('input', { type: 'checkbox' }),
    categoria: h('select', null, opcoes(app.cad.categorias.filter((c) => c.ativo && c.natureza === 'RECEITA').map((c) => [c.id, c.codigo + ' ' + c.nome]), '', 'Todas')),
    busca: h('input', { type: 'search', placeholder: 'Descrição, nome de quem pagou ou valor' }),
    valorDe: campoValor({ placeholder: 'mín.' }),
    valorAte: campoValor({ placeholder: 'máx.' }),
    plataforma: h('select', null, opcoes([['-', 'Sem plataforma']].concat((app.cad.plataformas || []).map((p) => [p, p])), '', 'Todas')),
  };
  const total = h('p', { class: 'resumo' });
  const tabela = h('div', { class: 'bloco rolagem' });
  let ultimas = [];
  const exportar = h('button', { onclick: () => exportarPlanilha('receitas-' + hojeIso(), ['Data', 'Empresa', 'Conta', 'Categoria', 'Plataforma', 'Descrição', 'Valor (R$)', 'Situação', 'Lançado por'],
    ultimas.map((x) => { const cb = app.contaBancaria(x.contaBancariaId); const cat = app.categoria(x.categoriaId);
      return [data(x.data), app.nomeEmpresa(x.empresaId), cb ? cb.apelido : '', cat ? cat.codigo + ' ' + cat.nome : '', x.plataforma || '', x.descricao, reaisPlanilha(x.valorCentavos), x.status === 'CANCELADA' ? 'Cancelada' : 'Ativa', x.lancadoPor]; })) }, 'Exportar (Excel ou PDF)');
  const carregarSeq = {};
  const carregar = async () => {
    const minha = (carregarSeq.n = (carregarSeq.n || 0) + 1);
    const r = await api('receitas.listar', { empresaId: filtro.empresa.value || undefined, de: filtro.de.value || undefined,
      ate: filtro.ate.value || undefined, incluirCanceladas: filtro.canceladas.checked, categoriaId: filtro.categoria.value || undefined,
      busca: filtro.busca.value.trim() || undefined, valorDe: filtro.valorDe.centavos || undefined, valorAte: filtro.valorAte.centavos || undefined,
      plataforma: filtro.plataforma.value || undefined });
    if (minha !== carregarSeq.n) return; // chegou uma busca mais nova
    ultimas = r.itens;
    limpar(total, h('span', null, (r.quantidade || r.itens.length) + ' entradas · total ', h('b', null, reais(r.totalCentavos))));
    subtitulo('Entradas lançadas conforme o extrato de cada conta bancária. Base da DRE gerencial.');
    limpar(tabela, !r.itens.length ? h('div', { class: 'vazio' }, 'Nenhuma entrada no período.') : h('table', { class: 'tabela' },
      h('thead', null, h('tr', null, ['Data', 'Empresa', 'Conta', 'Categoria', 'Descrição', 'Valor', ''].map((t, i) => h('th', { class: i === 5 ? 'direita' : '' }, t)))),
      h('tbody', null, r.itens.map((x) => {
        const cb = app.contaBancaria(x.contaBancariaId); const cat = app.categoria(x.categoriaId);
        const cancelada = x.status === 'CANCELADA';
        return h('tr', { style: cancelada ? { color: 'var(--nevoa)', textDecoration: 'line-through' } : null },
          h('td', { class: 'num' }, data(x.data)), h('td', null, app.nomeEmpresa(x.empresaId)), h('td', null, cb ? cb.apelido : ''),
          h('td', null, cat ? cat.nome : '', x.plataforma ? h('div', { class: 'secundario pequeno' }, x.plataforma) : null), h('td', null, x.descricao, cancelada ? h('div', { class: 'pequeno', style: { textDecoration: 'none' } }, 'Cancelada: ' + x.motivoCancelamento) : null),
          h('td', { class: 'direita num' }, reais(x.valorCentavos)),
          h('td', { style: { whiteSpace: 'nowrap' } }, fin && !cancelada ? h('button', { class: 'discreto', onclick: () => editarReceita(x, carregar) }, 'Editar') : null,
            fin && !cancelada ? h('button', { class: 'discreto', onclick: async (e) => {
            const motivo = await pedirMotivo('Excluir entrada (lançada errada ou em duplicidade)', 'Excluir entrada', true);
            if (!motivo) return;
            await comBotao(e.target, async () => {
              try { await api('receitas.cancelar', { receitaId: x.id, versao: x.versao, motivo }); toast('Entrada excluída.'); carregar(); } catch (err) { toast(err.message, { tipo: 'erro' }); }
            });
          } }, 'Excluir') : null));
      }))));
  };
  let espera;
  Object.values(filtro).forEach((el) => { if (el.classList.contains('valor')) return; el.addEventListener(el.type === 'search' ? 'input' : 'change', () => { clearTimeout(espera); espera = setTimeout(carregar, el.type === 'search' ? 350 : 0); }); });
  const btnFiltrar = h('button', { class: 'primario', onclick: () => carregar() }, 'Filtrar');
  const fixoReceitas = fixarFiltros('receitas', filtro);
  const btnLimpar = h('button', { class: 'discreto', onclick: () => { fixoReceitas.limpar(); carregar(); } }, 'Limpar filtros');
  await carregar();
  return [fin ? formReceita(carregar) : null,
    h('p', { class: 'secundario pequeno' }, 'As entradas dos extratos importados (em "Extratos e Soft Up") já entram aqui sozinhas.'),
    h('div', { class: 'bloco filtros' },
      h('label', { class: 'campo busca' }, 'Buscar', filtro.busca),
      h('label', { class: 'campo' }, 'Empresa', filtro.empresa), h('label', { class: 'campo' }, 'Categoria', filtro.categoria),
      (app.cad.plataformas || []).length ? h('label', { class: 'campo' }, 'Plataforma', filtro.plataforma) : null,
      h('label', { class: 'campo' }, 'De', filtro.de),
      h('label', { class: 'campo' }, 'Até', filtro.ate),
      h('label', { class: 'campo', style: { maxWidth: '120px' } }, 'Valor de', filtro.valorDe), h('label', { class: 'campo', style: { maxWidth: '120px' } }, 'até', filtro.valorAte),
      h('label', { class: 'check' }, filtro.canceladas, 'Mostrar excluídas'),
      h('div', { class: 'acoes', style: { alignSelf: 'end' } }, btnFiltrar, btnLimpar, exportar)),
    total, tabela];
}

/** Corrige uma entrada. Se veio do extrato, só descrição e categoria mudam (valor, data e conta seguem o banco). */
function editarReceita(x, depois) {
  return dialogo((fechar) => {
    const descricao = h('input', { maxlength: 200, value: x.descricao });
    const categoria = h('select', null, opcoes(app.categoriasDaEmpresa(x.empresaId, 'RECEITA').map((c) => [c.id, c.codigo + ' ' + c.nome]), x.categoriaId));
    const conta = h('select', null, opcoes(app.cad.contasBancarias.filter((c) => c.empresaId === x.empresaId && c.ativo && c.tipo !== 'APLICACAO').map((c) => [c.id, c.apelido]), x.contaBancariaId));
    const dataEl = h('input', { type: 'date', value: x.data, max: hojeIso() });
    const valor = campoValor(); valor.centavos = x.valorCentavos;
    const emp = app.cad.empresas.find((e) => e.id === x.empresaId);
    const listaPlat = emp && emp.marca === 'genial-mix' ? (app.cad.plataformas || []) : [];
    const plataforma = h('select', null, opcoes(listaPlat.map((p) => [p, p]), x.plataforma || '', 'Não informar'));
    const motivo = h('textarea', { maxlength: 500, placeholder: 'Por que está corrigindo (fica no histórico)' });
    const erro = h('p', { class: 'mensagem erro', hidden: true });
    const salvar = h('button', { class: 'primario' }, 'Salvar correção');
    salvar.onclick = () => comBotao(salvar, async () => {
      erro.hidden = true;
      const d = { receitaId: x.id, versao: x.versao, motivo: motivo.value.trim() };
      if (descricao.value.trim() !== x.descricao) d.descricao = descricao.value.trim();
      if (categoria.value !== x.categoriaId) d.categoriaId = categoria.value;
      if (conta.value !== x.contaBancariaId) d.contaBancariaId = conta.value;
      if (dataEl.value !== x.data) d.data = dataEl.value;
      if (valor.centavos !== x.valorCentavos) d.valorCentavos = valor.centavos;
      if (listaPlat.length && plataforma.value && plataforma.value !== (x.plataforma || '')) d.plataforma = plataforma.value;
      if (Object.keys(d).length === 3) { fechar(false); return; }
      const soPlataforma = Object.keys(d).length === 4 && d.plataforma;
      if (!soPlataforma && d.motivo.length < 5) { erro.textContent = 'Escreva o motivo (ao menos 5 caracteres).'; erro.hidden = false; return; }
      try { await api('receitas.editar', d); toast('Entrada corrigida.'); fechar(true); depois(); } catch (e) { erro.textContent = e.message; erro.hidden = false; }
    });
    return [h('h2', null, 'Corrigir entrada'),
      h('p', { class: 'secundario pequeno' }, 'Entradas que vieram do extrato só mudam descrição e categoria. Para tirar uma entrada lançada em duplicidade, use Excluir.'),
      h('div', { class: 'grade-campos' }, h('label', { class: 'campo largo' }, 'Descrição', descricao), h('label', { class: 'campo' }, 'Categoria', categoria),
        h('label', { class: 'campo' }, 'Conta', conta), h('label', { class: 'campo' }, 'Data', dataEl), h('label', { class: 'campo' }, 'Valor (R$)', valor),
        listaPlat.length ? h('label', { class: 'campo' }, 'Plataforma', plataforma) : null,
        h('label', { class: 'campo largo' }, 'Motivo', motivo)),
      erro, h('div', { class: 'acoes fim' }, h('button', { onclick: () => fechar(false) }, 'Voltar'), salvar)];
  });
}

function formReceita(depois) {
  const empresas = app.cad.empresas.filter((e) => e.ativo);
  const f = {
    empresa: h('select', null, opcoes(empresas.map((e) => [e.id, e.nome]), '', 'Escolha')),
    conta: h('select'),
    categoria: h('select', null, opcoes(app.categoriasDaEmpresa('', 'RECEITA').map((c) => [c.id, c.codigo + ' ' + c.nome]), '', 'Escolha')),
    data: h('input', { type: 'date', value: hojeIso(), max: hojeIso() }),
    valor: campoValor(),
    descricao: h('input', { maxlength: 200, placeholder: 'Ex.: vendas do dia, recebimento de cliente' }),
    plataforma: h('select'),
  };
  const blocoPlat = h('label', { class: 'campo', hidden: true }, 'Plataforma', f.plataforma);
  f.empresa.addEventListener('change', () => {
    const e = app.cad.empresas.find((x) => x.id === f.empresa.value);
    const lista = e && e.marca === 'genial-mix' ? (app.cad.plataformas || []) : [];
    limpar(f.plataforma, opcoes(lista.map((p) => [p, p]), '', 'Não informar'));
    blocoPlat.hidden = !lista.length;
    limpar(f.conta, opcoes(app.cad.contasBancarias.filter((c) => c.empresaId === f.empresa.value && c.ativo && c.tipo !== 'APLICACAO').map((c) => [c.id, c.apelido]), '', 'Escolha'));
    limpar(f.categoria, opcoes(app.categoriasDaEmpresa(f.empresa.value, 'RECEITA').map((c) => [c.id, c.codigo + ' ' + c.nome]), '', 'Escolha'));
  });
  const erro = h('p', { class: 'mensagem erro', hidden: true });
  const botao = h('button', { class: 'primario', type: 'submit' }, 'Lançar entrada');
  const enviar = async (confirmar) => api('receitas.lancar', { empresaId: f.empresa.value, contaBancariaId: f.conta.value, categoriaId: f.categoria.value,
    data: f.data.value, valorCentavos: f.valor.centavos, descricao: f.descricao.value.trim(), plataforma: f.plataforma.value || undefined, confirmarDuplicidade: confirmar || undefined });
  return h('form', { class: 'bloco', onsubmit: (e) => {
    e.preventDefault(); erro.hidden = true;
    return comBotao(botao, async () => {
      try {
        try { await enviar(false); } catch (err) {
          if (err.codigo !== 'DUPLICIDADE_POSSIVEL') throw err;
          const ok = await dialogo((fechar) => [h('h2', null, 'Entrada parecida já existe'), h('p', null, err.message),
            h('div', { class: 'acoes fim' }, h('button', { onclick: () => fechar(false) }, 'Voltar'), h('button', { class: 'primario', onclick: () => fechar(true) }, 'Lançar mesmo assim'))]);
          if (!ok) return;
          await enviar(true);
        }
        toast('Entrada lançada.'); f.valor.value = ''; f.descricao.value = ''; depois();
      } catch (err) { erro.textContent = err.message; erro.hidden = false; }
    });
  } }, h('h2', null, 'Nova entrada'),
  h('div', { class: 'grade-campos' },
    h('label', { class: 'campo' }, 'Empresa', f.empresa), h('label', { class: 'campo' }, 'Conta bancária', f.conta),
    h('label', { class: 'campo' }, 'Categoria', f.categoria), h('label', { class: 'campo' }, 'Data no extrato', f.data),
    h('label', { class: 'campo' }, 'Valor (R$)', f.valor), h('label', { class: 'campo' }, 'Descrição', f.descricao), blocoPlat),
  erro, h('div', { class: 'acoes fim', style: { marginTop: '14px' } }, botao));
}

// ---------------------------------------------------------------------------
// Fora do caixa (só registro): entradas que o dono recebeu e contas pagas fora da empresa
// ---------------------------------------------------------------------------

const FORMAS_RECEBIMENTO = { DINHEIRO: 'Dinheiro', PIX: 'Pix', CARTAO: 'Cartão', TRANSFERENCIA: 'Transferência', BOLETO: 'Boleto', OUTRO: 'Outro' };
const TIPOS_FORA = {
  ENTRADA: { nome: 'Venda recebida fora da empresa', curto: 'Entrada', pessoa: 'Cliente', oque: 'O que foi vendido', quem: 'Quem recebeu', exQuem: 'Ex.: Roberto (dono)', forma: 'PIX' },
  SAIDA: { nome: 'Conta paga fora da empresa', curto: 'Saída', pessoa: 'Favorecido', oque: 'O que foi pago', quem: 'Quem pagou', exQuem: 'Ex.: Roberto (dono)', forma: 'BOLETO' },
};

export async function telaRecebidosDono({ subtitulo }) {
  const fin = app.tem('FINANCEIRO');
  subtitulo('Dinheiro que não passou pela conta da empresa: vendas que o cliente pagou direto ao dono e contas (ex.: boleto no nome dele) pagas por fora. É só um registro: não entra no caixa, nas receitas nem na DRE.');
  const filtro = {
    tipo: h('select', null, opcoes([['ENTRADA', 'Só entradas'], ['SAIDA', 'Só saídas']], '', 'Entradas e saídas')),
    empresa: h('select', null, opcoes(app.cad.empresas.map((e) => [e.id, e.nome]), '', 'Todas')),
    de: h('input', { type: 'date' }),
    ate: h('input', { type: 'date' }),
    busca: h('input', { type: 'search', placeholder: 'Cliente, favorecido, descrição ou quem recebeu/pagou' }),
    cancelados: h('input', { type: 'checkbox' }),
  };
  const total = h('p', { class: 'resumo' });
  const lista = h('div', { class: 'bloco rolagem' });
  let ultimos = [];
  const exportar = h('button', { onclick: () => exportarPlanilha('fora-do-caixa-' + hojeIso(), ['Data', 'Tipo', 'Empresa', 'Cliente / favorecido', 'O que foi', 'Quem recebeu / pagou', 'Forma', 'Valor (R$)', 'Observações', 'Situação'],
    ultimos.map((x) => [data(x.data), TIPOS_FORA[x.tipo].curto, app.nomeEmpresa(x.empresaId), x.cliente, x.descricao, x.recebidoPor, FORMAS_RECEBIMENTO[x.formaRecebimento] || x.formaRecebimento,
      reaisPlanilha(x.tipo === 'SAIDA' ? -x.valorCentavos : x.valorCentavos), x.observacoes, x.status === 'CANCELADO' ? 'Cancelado' : 'Ativo'])) }, 'Exportar (Excel ou PDF)');
  const carregar = async () => {
    const r = await api('recebidosDono.listar', { tipo: filtro.tipo.value || undefined, empresaId: filtro.empresa.value || undefined, de: filtro.de.value || undefined,
      ate: filtro.ate.value || undefined, busca: filtro.busca.value.trim() || undefined, incluirCancelados: filtro.cancelados.checked });
    ultimos = r.itens;
    limpar(total, h('span', null, r.quantidade + (r.quantidade === 1 ? ' registro · ' : ' registros · '),
      'Entradas ', h('b', null, reais(r.totalCentavos)), ' · Saídas ', h('b', null, reais(r.totalSaidasCentavos || 0))));
    limpar(lista, !r.itens.length ? h('div', { class: 'vazio' }, 'Nenhum registro com esses filtros.') : h('table', { class: 'tabela' },
      h('thead', null, h('tr', null, ['Data', 'Tipo', 'Empresa', 'Cliente / favorecido', 'O que foi', 'Quem recebeu / pagou', 'Forma', 'Valor', ''].map((t, i) => h('th', { class: i === 7 ? 'direita' : '' }, t)))),
      h('tbody', null, r.itens.map((x) => {
        const cancelado = x.status === 'CANCELADO';
        return h('tr', { style: cancelado ? { color: 'var(--nevoa)', textDecoration: 'line-through' } : null },
          h('td', { class: 'num' }, data(x.data)), h('td', null, h('span', { class: 'etiqueta' + (x.tipo === 'SAIDA' ? ' urgente' : '') }, TIPOS_FORA[x.tipo].curto)),
          h('td', null, app.nomeEmpresa(x.empresaId)), h('td', null, x.cliente),
          h('td', null, x.descricao,
            x.observacoes ? h('div', { class: 'secundario pequeno' }, x.observacoes) : null,
            h('div', { class: 'secundario pequeno', style: { textDecoration: 'none' } }, 'Registrado por ' + x.lancadoPor + (cancelado ? ' · Cancelado: ' + x.motivoCancelamento : ''))),
          h('td', null, x.recebidoPor), h('td', null, FORMAS_RECEBIMENTO[x.formaRecebimento] || x.formaRecebimento),
          h('td', { class: 'direita num' }, (x.tipo === 'SAIDA' ? '− ' : '') + reais(x.valorCentavos)),
          h('td', null, fin && !cancelado ? h('button', { class: 'discreto', onclick: async (e) => {
            const motivo = await pedirMotivo('Cancelar registro', 'Cancelar registro', true);
            if (!motivo) return;
            await comBotao(e.target, async () => {
              try { await api('recebidosDono.cancelar', { registroId: x.id, versao: x.versao, motivo }); toast('Registro cancelado.'); carregar(); } catch (err) { toast(err.message, { tipo: 'erro' }); }
            });
          } }, 'Cancelar') : null));
      }))));
  };
  let espera;
  Object.values(filtro).forEach((el) => el.addEventListener(el.type === 'search' ? 'input' : 'change', () => {
    clearTimeout(espera); espera = setTimeout(carregar, el.type === 'search' ? 350 : 0);
  }));
  await carregar();
  return [fin ? formForaDoCaixa(carregar) : null,
    h('div', { class: 'bloco filtros' },
      h('label', { class: 'campo busca' }, 'Buscar', filtro.busca),
      h('label', { class: 'campo' }, 'Tipo', filtro.tipo),
      h('label', { class: 'campo' }, 'Empresa', filtro.empresa), h('label', { class: 'campo' }, 'De', filtro.de),
      h('label', { class: 'campo' }, 'Até', filtro.ate), h('label', { class: 'check' }, filtro.cancelados, 'Mostrar cancelados'),
      h('div', { class: 'acoes', style: { alignSelf: 'end' } }, exportar)),
    total, lista];
}

function formForaDoCaixa(depois) {
  const empresas = app.cad.empresas.filter((e) => e.ativo);
  let tipo = 'ENTRADA';
  const f = {
    empresa: h('select', null, opcoes(empresas.map((e) => [e.id, e.nome]), empresas.length === 1 ? empresas[0].id : '', empresas.length === 1 ? undefined : 'Escolha')),
    data: h('input', { type: 'date', value: hojeIso(), max: hojeIso() }),
    cliente: h('input', { maxlength: 120 }),
    descricao: h('input', { maxlength: 300 }),
    valor: campoValor(),
    forma: h('select', null, opcoes(Object.entries(FORMAS_RECEBIMENTO), 'PIX')),
    recebidoPor: h('input', { maxlength: 80 }),
    observacoes: h('input', { maxlength: 500 }),
  };
  const rot = { pessoa: h('span'), oque: h('span'), quem: h('span'), titulo: h('h2') };
  const aplicarTipo = () => {
    const t = TIPOS_FORA[tipo];
    rot.titulo.textContent = 'Novo registro: ' + t.nome.toLowerCase();
    rot.pessoa.textContent = t.pessoa; rot.oque.textContent = t.oque; rot.quem.textContent = t.quem;
    f.descricao.placeholder = tipo === 'ENTRADA' ? 'Ex.: 20 caixas de produto' : 'Ex.: boleto do fornecedor no nome do dono';
    f.recebidoPor.placeholder = t.exQuem;
    f.forma.value = t.forma;
  };
  const radios = h('div', { class: 'acoes', role: 'radiogroup', 'aria-label': 'Tipo de registro' }, Object.entries(TIPOS_FORA).map(([v, t]) =>
    h('label', { class: 'check' }, h('input', { type: 'radio', name: 'tipo-fora', value: v, checked: v === tipo, onchange: () => { tipo = v; aplicarTipo(); } }), t.nome)));
  aplicarTipo();
  const erro = h('p', { class: 'mensagem erro', hidden: true });
  const botao = h('button', { class: 'primario', type: 'submit' }, 'Registrar');
  return h('form', { class: 'bloco', onsubmit: (e) => {
    e.preventDefault(); erro.hidden = true;
    return comBotao(botao, async () => {
      try {
        await api('recebidosDono.lancar', { tipo, empresaId: f.empresa.value, data: f.data.value, cliente: f.cliente.value.trim(),
          descricao: f.descricao.value.trim(), valorCentavos: f.valor.centavos, formaRecebimento: f.forma.value,
          recebidoPor: f.recebidoPor.value.trim(), observacoes: f.observacoes.value.trim() || undefined });
        toast('Registrado.');
        ['cliente', 'descricao', 'valor', 'observacoes'].forEach((k) => { f[k].value = ''; });
        depois();
      } catch (err) { erro.textContent = err.message; erro.hidden = false; }
    });
  } }, rot.titulo, radios,
  h('div', { class: 'grade-campos', style: { marginTop: '10px' } },
    h('label', { class: 'campo' }, 'Empresa', f.empresa), h('label', { class: 'campo' }, 'Data', f.data),
    h('label', { class: 'campo' }, rot.pessoa, f.cliente), h('label', { class: 'campo' }, rot.oque, f.descricao),
    h('label', { class: 'campo' }, 'Valor (R$)', f.valor), h('label', { class: 'campo' }, 'Forma', f.forma),
    h('label', { class: 'campo' }, rot.quem, f.recebidoPor), h('label', { class: 'campo' }, 'Observações', h('span', { class: 'dica' }, 'Opcional'), f.observacoes)),
  erro, h('div', { class: 'acoes fim', style: { marginTop: '14px' } }, botao));
}

// ---------------------------------------------------------------------------
// Contas recorrentes
// ---------------------------------------------------------------------------

const PERIODO = { MENSAL: 'Mensal', QUINZENAL: 'Quinzenal', SEMANAL: 'Semanal', ANUAL: 'Anual' };

export async function telaRecorrentes({ subtitulo }) {
  const fin = app.tem('FINANCEIRO');
  const encerradas = h('input', { type: 'checkbox' });
  const tabela = h('div', { class: 'bloco rolagem' });
  let todas = []; let textoBusca = '';
  const busca = buscaLocal('Fornecedor, descrição ou valor', (b) => { textoBusca = b; carregar(true); });
  const filtradas = () => todas.filter((r) => bateBusca(textoBusca, r.fornecedorNome, r.descricao, app.nomeEmpresa(r.empresaId), r.valorCentavos));
  const exportar = h('button', { onclick: () => exportarPlanilha('recorrentes-' + hojeIso(), ['Fornecedor', 'Descrição', 'Empresa', 'Repete', 'Valor (R$)', 'Tipo de valor', 'Próximo vencimento', 'Termina em', 'Situação'],
    filtradas().map((r) => [r.fornecedorNome, r.descricao, app.nomeEmpresa(r.empresaId), PERIODO[r.periodicidade], reaisPlanilha(r.valorCentavos), r.valorTipo === 'ESTIMADO' ? 'Estimado' : 'Fixo',
      r.ativo ? data(r.proximoVencimento) : '', data(r.termino), r.ativo ? 'Ativa' : 'Encerrada'])) }, 'Exportar (Excel ou PDF)');
  const carregar = async (soFiltrar) => {
    if (soFiltrar !== true) todas = await api('recorrencias.listar', { incluirEncerradas: encerradas.checked });
    const lista = filtradas();
    subtitulo('Cada conta é criada sozinha, como "Prevista", alguns dias antes do vencimento.');
    limpar(tabela, !lista.length ? h('div', { class: 'vazio' }, 'Nenhuma conta recorrente.', fin ? h('p', { class: 'pequeno' }, 'Para criar, use "+ Nova conta" em Contas a pagar e escolha "Repete todo mês/semana".') : null)
      : h('table', { class: 'tabela' },
        h('thead', null, h('tr', null, ['Fornecedor', 'Empresa', 'Repete', 'Valor', 'Próximo vencimento', ''].map((t, i) => h('th', { class: i === 3 ? 'direita' : '' }, t)))),
        h('tbody', null, lista.map((r) => h('tr', { style: r.ativo ? null : { color: 'var(--nevoa)' } },
          h('td', null, h('div', null, h('b', null, r.fornecedorNome)), h('div', { class: 'pequeno secundario' }, r.descricao)),
          h('td', null, app.nomeEmpresa(r.empresaId)),
          h('td', null, PERIODO[r.periodicidade] + (r.termino ? ' até ' + data(r.termino) : '')),
          h('td', { class: 'direita num' }, reais(r.valorCentavos), r.valorTipo === 'ESTIMADO' ? h('div', { class: 'pequeno secundario' }, 'estimado') : null),
          h('td', { class: 'num' }, r.ativo ? data(r.proximoVencimento) : 'Encerrada'),
          h('td', null, fin && r.ativo ? h('div', { class: 'acoes' },
            h('button', { class: 'discreto', onclick: () => alterarRecorrencia(r, carregar) }, 'Alterar valor'),
            h('button', { class: 'discreto', style: { color: 'var(--st-devolvido)' }, onclick: async (e) => {
              const motivo = await pedirMotivo('Encerrar conta recorrente', 'Encerrar', true);
              if (!motivo) return;
              await comBotao(e.target, async () => {
                try { await api('recorrencias.encerrar', { recorrenciaId: r.id, versao: r.versao, motivo }); toast('Recorrência encerrada. As contas já criadas continuam.'); carregar(); } catch (err) { toast(err.message, { tipo: 'erro' }); }
              });
            } }, 'Encerrar')) : null))))));
  };
  encerradas.addEventListener('change', carregar);
  await carregar();
  return [h('div', { class: 'acoes' }, h('button', { class: 'discreto', onclick: () => app.navegar('contas') }, '← Voltar para Contas a pagar'),
    fin ? h('button', { class: 'primario', onclick: () => app.navegar('lancar') }, 'Nova conta recorrente') : null,
    h('label', { class: 'check' }, encerradas, 'Mostrar encerradas')),
    h('div', { class: 'bloco filtros' }, h('label', { class: 'campo busca' }, 'Buscar', busca), h('div', { class: 'acoes', style: { alignSelf: 'end' } }, h('button', { class: 'primario', onclick: () => carregar(true) }, 'Filtrar'), exportar)), tabela];
}

function alterarRecorrencia(r, depois) {
  return dialogo((fechar) => {
    const valor = campoValor(); valor.centavos = r.valorCentavos;
    const motivo = h('input', { maxlength: 200, placeholder: 'Ex.: reajuste anual do aluguel' });
    const erro = h('p', { class: 'mensagem erro', hidden: true });
    const botao = h('button', { class: 'primario' }, 'Salvar');
    botao.onclick = () => comBotao(botao, async () => {
      try {
        await api('recorrencias.salvar', { id: r.id, versao: r.versao, valorCentavos: valor.centavos, motivo: motivo.value.trim() || undefined });
        fechar(true); toast('Valor alterado para as próximas contas.'); depois();
      } catch (e) { erro.textContent = e.message; erro.hidden = false; }
    });
    return [h('h2', null, 'Alterar valor'), h('p', { class: 'secundario pequeno' }, 'Vale para as próximas contas. As já criadas não mudam.'),
      h('label', { class: 'campo' }, 'Novo valor (R$)', valor), h('label', { class: 'campo' }, 'Motivo', motivo), erro,
      h('div', { class: 'acoes fim' }, h('button', { onclick: () => fechar(false) }, 'Voltar'), botao)];
  });
}

// ---------------------------------------------------------------------------
// Fornecedores
// ---------------------------------------------------------------------------

export async function telaFornecedores({ subtitulo }) {
  subtitulo('Cadastre os fornecedores frequentes: o nome aparece como sugestão ao lançar e solicitar contas.');
  const busca = h('input', { type: 'search', placeholder: 'Buscar fornecedor' });
  const tabela = h('div', { class: 'bloco rolagem' });
  let ultimos = [];
  const exportar = h('button', { onclick: () => exportarPlanilha('fornecedores-' + hojeIso(), ['Nome', 'CPF/CNPJ', 'Categoria de costume', 'Dados para pagamento'],
    ultimos.map((f) => { const c = app.cad.categorias.find((x) => x.codigo === f.categoriaCodigo); return [f.nome, formatarDocumento(f.documento), c ? c.codigo + ' ' + c.nome : '', f.dadosPagamento || '']; })) }, 'Exportar (Excel ou PDF)');
  let consulta = 0;
  const carregar = async () => {
    const minha = ++consulta; // só a última busca desenha (evita itens repetidos quando as respostas chegam fora de ordem)
    const lista = await api('fornecedores.listar', { busca: busca.value.trim() || undefined });
    if (minha !== consulta) return;
    ultimos = lista;
    limpar(tabela, !lista.length ? h('div', { class: 'vazio' }, 'Nenhum fornecedor cadastrado.') : h('table', { class: 'tabela' },
      h('thead', null, h('tr', null, h('th', null, 'Nome'), h('th', null, 'CPF/CNPJ'), h('th', null, 'Dados para pagamento'), h('th', null, ''))),
      h('tbody', null, lista.map((f) => h('tr', null, h('td', null, f.nome), h('td', { class: 'num' }, formatarDocumento(f.documento)),
        h('td', { class: 'pequeno' }, f.dadosPagamento || ''), h('td', null, h('button', { class: 'discreto', onclick: () => formFornecedor(f, carregar) }, 'Editar')))))));
  };
  let espera;
  busca.addEventListener('input', () => { clearTimeout(espera); espera = setTimeout(carregar, 300); });
  await carregar();
  return [h('div', { class: 'acoes' }, h('button', { class: 'primario', onclick: () => formFornecedor(null, carregar) }, 'Novo fornecedor'), h('div', { style: { flex: '1 1 260px' } }, busca), h('button', { onclick: () => carregar() }, 'Filtrar'), exportar), tabela];
}

function formatarDocumento(d) {
  if (!d) return '';
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  return d;
}

function formFornecedor(f, depois) {
  return dialogo((fechar) => {
    const nome = h('input', { value: f ? f.nome : '', maxlength: 120 });
    const doc = h('input', { value: f ? formatarDocumento(f.documento) : '', maxlength: 18, inputmode: 'numeric' });
    const pag = h('textarea', { value: f ? f.dadosPagamento || '' : '', maxlength: 300 });
    const catAtual = f && f.categoriaCodigo ? app.cad.categorias.find((c) => c.codigo === f.categoriaCodigo) : null;
    const categoria = h('select', null, opcoes(app.cad.categorias.filter((c) => c.ativo && c.natureza === 'DESPESA').map((c) => [c.codigo, c.codigo + ' ' + c.nome]),
      catAtual ? catAtual.codigo : '', 'Nenhuma'));
    const erro = h('p', { class: 'mensagem erro', hidden: true });
    const botao = h('button', { class: 'primario' }, 'Salvar');
    botao.onclick = () => comBotao(botao, async () => {
      try {
        await api('fornecedores.salvar', Object.assign(f ? { id: f.id, versao: f.versao } : {}, { nome: nome.value.trim(), documento: doc.value.trim(), dadosPagamento: pag.value.trim(), categoriaCodigo: categoria.value }));
        fechar(true); toast('Fornecedor salvo.'); depois();
      } catch (e) { erro.textContent = e.message; erro.hidden = false; }
    });
    return [h('h2', null, f ? 'Editar fornecedor' : 'Novo fornecedor'),
      h('label', { class: 'campo' }, 'Nome ou razão social', nome),
      h('label', { class: 'campo' }, 'CPF ou CNPJ', h('span', { class: 'dica' }, 'Opcional'), doc),
      h('label', { class: 'campo' }, 'Categoria de costume', h('span', { class: 'dica' }, 'Já vem escolhida ao lançar uma conta deste fornecedor.'), categoria),
      h('label', { class: 'campo' }, 'Dados para pagamento', h('span', { class: 'dica' }, 'Chave Pix ou banco/agência/conta. Só o financeiro vê.'), pag),
      erro, h('div', { class: 'acoes fim' }, h('button', { onclick: () => fechar(false) }, 'Voltar'), botao)];
  });
}
