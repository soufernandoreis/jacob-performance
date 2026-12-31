/**
 * Simulado HYROX 31/01 · inscrições com pagamento pela InfinitePay
 *
 * Fluxo:
 * 1. A página envia a inscrição (acao: "reservar"). O script confere os dados,
 *    bloqueia WhatsApp repetido, segura a vaga por PRAZO_MIN minutos e cria o
 *    link de pagamento na InfinitePay.
 * 2. O atleta paga (Pix ou cartão) na página da InfinitePay.
 * 3. A InfinitePay devolve o atleta para a página (redirect) e também avisa
 *    este script (webhook). Nos dois casos o script confere o pagamento direto
 *    na InfinitePay (payment_check) antes de marcar "Pago".
 * 4. Só com "Pago" a inscrição está confirmada.
 *
 * Como instalar: Extensões > Apps Script > cole este código > Implantar >
 * Gerenciar implantações > editar (lápis) > Versão: Nova versão > Implantar.
 */

// ===== CONFIGURAÇÃO =====
var INFINITE_TAG = 'whistaguedes';   // InfiniteTag da conta que recebe, sem o $
var PAGINA_URL   = 'https://jacob-performance-git-simulado-jan-fernandonandoreis-8512s-projects.vercel.app/hyrox/'; // TESTE. No oficial: https://jacob-performance.vercel.app/hyrox/ // para onde o atleta volta depois de pagar
var ABA          = 'Simulado 31-01';
var TOTAL_DUPLAS = 0;                    // 0 = sem limite de duplas
var PRAZO_MIN    = 30;                   // minutos para pagar antes de a vaga voltar
var VALORES      = { dois: 3000, um: 4000, nenhum: 5000 }; // em centavos
var TESTE_VALOR_CENTAVOS = 100;            // ex.: 100 cobra R$ 1,00 em qualquer inscrição (só para teste). 0 = valores reais.

var API = 'https://api.checkout.infinitepay.io';
var COLS = ['Data', 'Pedido', 'Status', 'Percurso', 'Categoria', 'Treinam no box', 'Atleta 1', 'WhatsApp 1',
            'Atleta 2', 'WhatsApp 2', 'Valor', 'Pago em', 'Transação', 'Recibo', 'Link de pagamento', 'Fatura'];
var C = {}; COLS.forEach(function(n, i){ C[n] = i; });
var BOX_TXT = { dois: 'Sim, os dois', um: 'Só um', nenhum: 'Não' };

// ===== ENTRADAS =====
function doGet(e) {
  return json_({ total: ocupadas_(linhas_()) , vagas: TOTAL_DUPLAS });
}

function doPost(e) {
  var d = {};
  try { d = JSON.parse(e.postData.contents || '{}'); } catch (err) { return json_({ ok: false, reason: 'dados' }); }
  if (d.invoice_slug || d.transaction_nsu && !d.acao) return webhook_(d);   // aviso da InfinitePay
  if (d.acao === 'reservar')  return reservar_(d);
  if (d.acao === 'confirmar') return confirmar_(d.order_nsu, d.transaction_nsu, d.slug);
  if (d.acao === 'cancelar')  return cancelar_(d.pedido);
  return json_({ ok: false, reason: 'acao' });
}

// ===== RESERVA + LINK =====
function reservar_(d) {
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    var mod = d.modalidade === 'Reduzido' ? 'Reduzido' : 'Completo';
    var cat = ['Masculina', 'Feminina', 'Mista'].indexOf(d.categoria) >= 0 ? d.categoria : '';
    var box = VALORES[d.alunos] ? d.alunos : '';
    var n1 = nome_(d.n1), n2 = nome_(d.n2), z1 = tel_(d.z1), z2 = tel_(d.z2);
    if (!cat || !box || !n1 || !n2) return json_({ ok: false, reason: 'dados' });
    if (!valido_(z1) || !valido_(z2)) return json_({ ok: false, reason: 'whatsapp' });
    if (z1 === z2) return json_({ ok: false, reason: 'mesmo' });

    var rows = linhas_();
    // "Corrigir dados": a reserva anterior da mesma dupla (ainda sem pagamento) é cancelada antes de conferir os números
    if (d.substituir) rows.forEach(function(r, i){
      if (String(r[C['Pedido']]) === String(d.substituir) && r[C['Status']] === 'Aguardando pagamento' &&
          [String(r[C['WhatsApp 1']]), String(r[C['WhatsApp 2']])].some(function(z){ return z === z1 || z === z2; })) {
        aba_().getRange(i + 2, C['Status'] + 1).setValue('Cancelado (dados corrigidos)');
        r[C['Status']] = 'Cancelado (dados corrigidos)';
      }
    });
    var ativos = rows.filter(ativa_);
    if (TOTAL_DUPLAS && ativos.length >= TOTAL_DUPLAS) return json_({ ok: false, reason: 'full', total: ativos.length });
    var usados = {};
    ativos.forEach(function(r){ usados[String(r[C['WhatsApp 1']])] = 1; usados[String(r[C['WhatsApp 2']])] = 1; });
    if (usados[z1]) return json_({ ok: false, reason: 'dup', atleta: 1 });
    if (usados[z2]) return json_({ ok: false, reason: 'dup', atleta: 2 });

    var valor = TESTE_VALOR_CENTAVOS > 0 ? TESTE_VALOR_CENTAVOS : VALORES[box];
    var pedido = 'SIM' + Utilities.formatDate(new Date(), 'America/Sao_Paulo', 'MMddHHmmss') + Math.floor(Math.random() * 90 + 10);
    var corpo = {
      handle: INFINITE_TAG,
      order_nsu: pedido,
      items: [{ description: 'Simulado HYROX 31/01 · ' + mod + ' · dupla ' + n1 + ' e ' + n2, price: valor, quantity: 1 }],
      redirect_url: PAGINA_URL,
      webhook_url: ScriptApp.getService().getUrl(),
      customer: { name: n1, phone_number: '+55' + z1 }
    };
    var res = UrlFetchApp.fetch(API + '/links', { method: 'post', contentType: 'application/json', payload: JSON.stringify(corpo), muteHttpExceptions: true });
    var r = {}; try { r = JSON.parse(res.getContentText()); } catch (err) {}
    var link = acharLink_(r);
    if (res.getResponseCode() >= 300 || !link) {
      console.error('InfinitePay /links', res.getResponseCode(), res.getContentText());
      return json_({ ok: false, reason: 'pagamento' });
    }
    var slug = r.slug || r.invoice_slug || '';
    var linha = []; linha[COLS.length - 1] = '';
    linha[C['Data']] = new Date(); linha[C['Pedido']] = pedido; linha[C['Status']] = 'Aguardando pagamento';
    linha[C['Percurso']] = mod; linha[C['Categoria']] = cat; linha[C['Treinam no box']] = BOX_TXT[box];
    linha[C['Atleta 1']] = n1; linha[C['WhatsApp 1']] = z1; linha[C['Atleta 2']] = n2; linha[C['WhatsApp 2']] = z2;
    linha[C['Valor']] = valor / 100; linha[C['Link de pagamento']] = link; linha[C['Fatura']] = slug;
    aba_().appendRow(linha.map(function(v){ return v === undefined ? '' : v; }));
    return json_({ ok: true, url: link, pedido: pedido, valor: valor / 100, total: ativos.length + 1 });
  } finally { lock.releaseLock(); }
}

/* "Corrigir dados" na página: libera a reserva que ainda não foi paga */
function cancelar_(pedido) {
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    var rows = linhas_();
    for (var i = 0; i < rows.length; i++) if (String(rows[i][C['Pedido']]) === String(pedido) && rows[i][C['Status']] === 'Aguardando pagamento') {
      aba_().getRange(i + 2, C['Status'] + 1).setValue('Cancelado (dados corrigidos)'); return json_({ ok: true });
    }
    return json_({ ok: false });
  } finally { lock.releaseLock(); }
}

// ===== CONFIRMAÇÃO =====
function webhook_(d) {
  var r = confirmarCore_(d.order_nsu, d.transaction_nsu, d.invoice_slug || d.slug);
  return json_({ ok: r.ok });
}
function confirmar_(pedido, tnsu, slug) { return json_(confirmarCore_(pedido, tnsu, slug)); }

function confirmarCore_(pedido, tnsu, slug) {
  if (!pedido || !tnsu || !slug) return { ok: false, reason: 'dados' };
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    var sh = aba_(), rows = linhas_(), i = -1;
    for (var k = 0; k < rows.length; k++) if (String(rows[k][C['Pedido']]) === String(pedido)) { i = k; break; }
    if (i < 0) return { ok: false, reason: 'pedido' };
    var row = rows[i], info = resumo_(row);
    if (row[C['Status']] === 'Pago') return { ok: true, paid: true, inscricao: info };
    if (row[C['Fatura']] && String(row[C['Fatura']]) !== String(slug)) return { ok: false, reason: 'fatura' };

    var res = UrlFetchApp.fetch(API + '/payment_check', { method: 'post', contentType: 'application/json',
      payload: JSON.stringify({ handle: INFINITE_TAG, order_nsu: pedido, transaction_nsu: tnsu, slug: slug }), muteHttpExceptions: true });
    var p = {}; try { p = JSON.parse(res.getContentText()); } catch (err) {}
    var esperado = Math.round(Number(row[C['Valor']]) * 100);
    if (!(p.success && p.paid && Number(p.amount) >= esperado)) return { ok: true, paid: false, inscricao: info };

    var linha = i + 2;
    var expirou = (new Date() - new Date(row[C['Data']])) / 60000 > PRAZO_MIN;
    var status = 'Pago';
    if (TOTAL_DUPLAS && expirou && ocupadas_(rows) >= TOTAL_DUPLAS) status = 'Pago após expirar (verificar)';
    sh.getRange(linha, C['Status'] + 1).setValue(status);
    sh.getRange(linha, C['Pago em'] + 1).setValue(new Date());
    sh.getRange(linha, C['Transação'] + 1).setValue(tnsu);
    if (!row[C['Fatura']]) sh.getRange(linha, C['Fatura'] + 1).setValue(slug);
    return { ok: true, paid: true, inscricao: info };
  } finally { lock.releaseLock(); }
}

// ===== APOIO =====
function aba_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(ABA);
  if (!sh) { sh = ss.insertSheet(ABA); sh.appendRow(COLS); sh.setFrozenRows(1); sh.getRange(1, 1, 1, COLS.length).setFontWeight('bold'); }
  return sh;
}
function linhas_() { var sh = aba_(), n = sh.getLastRow(); return n < 2 ? [] : sh.getRange(2, 1, n - 1, COLS.length).getValues(); }
function ativa_(r) {
  var s = r[C['Status']];
  if (s === 'Pago' || s === 'Pago após expirar (verificar)') return true;
  return s === 'Aguardando pagamento' && (new Date() - new Date(r[C['Data']])) / 60000 <= PRAZO_MIN;
}
function ocupadas_(rows) { return rows.filter(ativa_).length; }
function resumo_(r) { return { n1: r[C['Atleta 1']], n2: r[C['Atleta 2']], modalidade: r[C['Percurso']], categoria: r[C['Categoria']], valor: r[C['Valor']] }; }
function nome_(v) { v = String(v || '').trim().split(/\s+/)[0].replace(/[<>=+]/g, '').slice(0, 20); return v.length >= 2 ? v : ''; }
function tel_(v) { var d = String(v || '').replace(/\D/g, ''); if (d.length > 11 && d.indexOf('55') === 0) d = d.slice(2); return d; }
function valido_(z) { return z.length === 10 || z.length === 11; }
function acharLink_(r) {
  if (!r || typeof r !== 'object') return '';
  var c = r.url || r.link || r.checkout_url || r.payment_url || (r.data && (r.data.url || r.data.link));
  if (c) return c;
  for (var k in r) if (typeof r[k] === 'string' && /^https:\/\/checkout\./.test(r[k])) return r[k];
  return '';
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/** Rode uma vez pelo editor (botão Executar) para autorizar e criar a aba. */
function configurar() { aba_(); }

/** Opcional: marca como "Expirado" quem não pagou no prazo (pode virar acionador de 15 em 15 min). */
function marcarExpirados() {
  var sh = aba_(), rows = linhas_();
  rows.forEach(function(r, i){
    if (r[C['Status']] === 'Aguardando pagamento' && (new Date() - new Date(r[C['Data']])) / 60000 > PRAZO_MIN)
      sh.getRange(i + 2, C['Status'] + 1).setValue('Expirado');
  });
}

/** Teste: cria um link de R$ 1,00 na InfinitePay e mostra a resposta no registro de execução. */
function testarLink() {
  var res = UrlFetchApp.fetch(API + '/links', { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ handle: INFINITE_TAG, order_nsu: 'TESTE' + Date.now(), redirect_url: PAGINA_URL,
      items: [{ description: 'Teste Simulado', price: 100, quantity: 1 }] }) });
  console.log(res.getResponseCode() + ' ' + res.getContentText());
}
