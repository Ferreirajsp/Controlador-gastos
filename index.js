require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const { Parser } = require('json2csv');
const { Transaction } = require('./models'); // Certifique-se que models.js está correto

const BOT_TOKEN = process.env.BOT_TOKEN;
const MONGO_URI = process.env.MONGO_URI;

if (!BOT_TOKEN) {
  console.error('Missing BOT_TOKEN in .env');
  process.exit(1);
}
if (!MONGO_URI) {
  console.error('Missing MONGO_URI in .env');
  process.exit(1);
}

// Map para armazenar o estado de registro de cada usuário
// Ex: { userId: { step: 'waiting_for_title', data: {} } }
const registrationState = new Map();

mongoose.connect(MONGO_URI, { useNewUrlParser: true, useUnifiedTopology: true })
  .then(() => console.log('MongoDB connected'))
  .catch(err => { console.error('MongoDB connection error:', err); process.exit(1); });

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

function shortId(id) {
  return id.toString().slice(-6);
}

// --- Funções de Ajuda e Layout ---

// Define o layout principal de botões
const mainKeyboard = {
  reply_markup: {
    keyboard: [
      [{ text: "📝 Registrar gasto" }, { text: "🔍 Consultar gastos" }],
      [{ text: "💰 Total gasto no mês" }, { text: "🗑️ Excluir gasto por ID" }]
    ],
    resize_keyboard: true,
    one_time_keyboard: false
  }
};

const hideKeyboard = {
    reply_markup: {
        remove_keyboard: true
    }
};

// --- Comandos de Abertura (Start e Menu) ---

bot.onText(/\/start|\/menu/, (msg) => {
  registrationState.delete(msg.from.id); // Limpa o estado atual
  const welcomeMessage = `Olá, ${msg.from.first_name}! Escolha uma opção abaixo para gerenciar seus pagamentos:`;
  bot.sendMessage(msg.chat.id, welcomeMessage, mainKeyboard);
});

bot.onText(/\/help/, (msg) => {
  bot.sendMessage(msg.chat.id, 
    `Comandos disponíveis:\n` +
    `* 📝 Registrar gasto (Botão): Inicia o registro passo a passo.\n` +
    `* 🔍 Consultar gastos (Botão): Lista os 20 últimos registros.\n` +
    `* 💰 Total gasto no mês (Botão): Mostra o total.\n` +
    `* 🗑️ /delete ID: Exclui um registro específico.\n` +
    `* /export: Exporta todos os dados para CSV.\n` +
    `* /menu: Volta ao menu principal.`
  , mainKeyboard);
});

// --- Lógica Principal (Manipulação de Mensagens e Botões) ---

bot.on('message', async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = msg.text;

  // 1. Lógica do Menu Principal (clique nos botões)
  if (text === "📝 Registrar gasto") {
    registrationState.set(userId, { step: 'waiting_for_title', data: { type: 'payment' } });
    return bot.sendMessage(chatId, "Ok! Qual o **título/descrição** desse gasto?", hideKeyboard);

  } else if (text === "🔍 Consultar gastos") {
    return handleListCommand(msg);

  } else if (text === "💰 Total gasto no mês") {
    return handleTotalCommand(msg);

  } else if (text === "🗑️ Excluir gasto por ID") {
    return bot.sendMessage(chatId, "Para excluir, use o comando: `/delete ID_CURTO`. Exemplo: `/delete a5d3f9`\nUse /list para ver os IDs.");
  } 
  
  // Ignora comandos padrão (/start, /menu, /delete, /export, etc.)
  if (text && text.startsWith('/')) {
      // Deixa o onText cuidar de /delete e /export
      if(text.startsWith('/delete') || text.startsWith('/export')) return;
      return bot.sendMessage(chatId, "Comando não reconhecido. Use /menu para voltar.");
  }

  // 2. Lógica de Registro Passo a Passo (Baseado no Estado)
  const state = registrationState.get(userId);

  if (state) {
    switch (state.step) {
      case 'waiting_for_title':
        state.data.description = text.trim() || 'Sem descrição';
        state.step = 'waiting_for_date';
        bot.sendMessage(chatId, "Certo. Qual a **data** do gasto? (Use o formato YYYY-MM-DD, ou digite 'hoje')");
        break;

      case 'waiting_for_date':
        let date = new Date();
        if (text.toLowerCase() !== 'hoje' && !/^\d{4}-\d{2}-\d{2}$/.test(text)) {
          return bot.sendMessage(chatId, "Formato de data inválido. Use YYYY-MM-DD ou 'hoje'.");
        }
        if (text.toLowerCase() !== 'hoje') {
            date = new Date(text);
        }
        state.data.date = date;
        state.step = 'waiting_for_amount';
        bot.sendMessage(chatId, "Entendido. Qual o **valor** do gasto? (Use ponto ou vírgula como decimal)");
        break;

      case 'waiting_for_amount':
        const amount = parseFloat(text.replace(',', '.'));
        if (isNaN(amount) || amount <= 0) {
          return bot.sendMessage(chatId, "Valor inválido. Por favor, digite apenas números positivos.");
        }
        state.data.amount = amount;
        
        // Finaliza e Salva
        try {
          const doc = await Transaction.create({
            userId: userId,
            type: state.data.type,
            amount: state.data.amount,
            description: state.data.description,
            date: state.data.date
          });
          
          registrationState.delete(userId); // Limpa o estado
          bot.sendMessage(chatId, 
            `✅ Gasto registrado com sucesso! (ID: ${shortId(doc._id)})\n` +
            `* Título: ${doc.description}\n` +
            `* Data: ${doc.date.toISOString().slice(0,10)}\n` +
            `* Valor: R$ ${doc.amount.toFixed(2)}`,
            mainKeyboard // Volta a mostrar o menu
          );
        } catch (e) {
            console.error("Erro ao salvar transação:", e);
            registrationState.delete(userId);
            bot.sendMessage(chatId, "❌ Erro ao salvar o registro. Tente novamente ou use /menu.");
        }
        break;
    }
  } else {
    // Se não estiver em estado de registro, exibe o menu/help
    // Apenas envia a mensagem se não for uma resposta de menu
    if (!["📝 Registrar gasto", "🔍 Consultar gastos", "💰 Total gasto no mês", "🗑️ Excluir gasto por ID"].includes(text)) {
         bot.sendMessage(chatId, "Opção não reconhecida. Use o menu ou envie /menu.", mainKeyboard);
    }
  }
});

// --- Comandos de Listagem e Total (Reaproveitados) ---

async function handleListCommand(msg) {
  const chatId = msg.chat.id;
  const docs = await Transaction.find({ userId: msg.from.id }).sort({ date: -1 }).limit(20);
  if (!docs.length) return bot.sendMessage(chatId, 'Nenhum registro encontrado.');
  const lines = docs.map(d => `${shortId(d._id)} | ${d.date.toISOString().slice(0,10)} | ${d.type === 'payment' ? '💸' : '🛒'} R$ ${d.amount.toFixed(2)} - ${d.description}`);
  bot.sendMessage(chatId, '📋 Seus últimos registros:\n' + lines.join('\n'));
}

async function handleTotalCommand(msg) {
  const chatId = msg.chat.id;
  
  // Calcula o primeiro e último dia do mês atual
  const today = new Date();
  const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const endOfMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0, 23, 59, 59, 999);

  const docs = await Transaction.find({ 
    userId: msg.from.id,
    date: { $gte: startOfMonth, $lte: endOfMonth } // Filtra por mês atual
  });

  const total = docs.reduce((s, d) => s + d.amount, 0);
  
  const monthName = today.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  
  bot.sendMessage(chatId, `💰 **Total gasto em ${monthName}**: R$ ${total.toFixed(2)}`);
}

// --- Comando /delete (Reaproveitado) ---
bot.onText(/\/delete\s+(\S+)/i, async (msg, match) => {
  const chatId = msg.chat.id;
  const short = match[1].trim();
  const docs = await Transaction.find({ userId: msg.from.id });
  const found = docs.find(d => shortId(d._id) === short);
  if (!found) return bot.sendMessage(chatId, 'ID não encontrado. Use /list ou o botão "Consultar gastos" para ver os IDs.');
  await Transaction.deleteOne({ _id: found._id });
  bot.sendMessage(chatId, `🗑️ Registro ${short} excluído.`, mainKeyboard);
});

// --- Comando /export (Reaproveitado) ---
bot.onText(/\/export/i, async (msg) => {
  const chatId = msg.chat.id;
  const docs = await Transaction.find({ userId: msg.from.id }).sort({ date: -1 });
  if (!docs.length) return bot.sendMessage(chatId, 'Nenhum registro para exportar.');
  const exportDir = path.join(__dirname, 'exports');
  if (!fs.existsSync(exportDir)) fs.mkdirSync(exportDir);
  
  // Mapeia os documentos para o formato CSV, garantindo que o _id seja string
  const dataToExport = docs.map(d => ({ 
    _id: d._id.toString(), 
    date: d.date.toISOString().slice(0,10), // Formato YYYY-MM-DD
    type: d.type, 
    amount: d.amount, 
    description: d.description 
  }));

  const filename = `exports/transactions_${msg.from.id}_${Date.now()}.csv`;
  const fields = ['_id','date','type','amount','description'];
  const parser = new Parser({ fields });
  const csv = parser.parse(dataToExport);
  
  fs.writeFileSync(filename, csv);
  await bot.sendDocument(chatId, filename, {}, { filename: path.basename(filename) });
  bot.sendMessage(chatId, '✅ Exportação concluída!', mainKeyboard);
});

console.log('Bot running...');