const express = require('express'); // 引入 Express 模組，用來建立 HTTP 伺服器與提供靜態網頁
const http = require('http'); // 引入 Node.js 內建 http 模組，讓 Express 與 Socket.IO 共用同一個伺服器
const { Server } = require('socket.io'); // 引入 Socket.IO 的 Server 類別，處理即時雙向連線
const path = require('path'); // 引入 Node.js 內建 path 模組，安全處理跨平台的檔案路徑

const app = express(); // 建立 Express 應用程式實例
const server = http.createServer(app); // 建立 HTTP 伺服器並掛載 Express 應用程式

const PORT = Number(process.env.PORT) || 3000; // 從環境變數讀取埠號 PORT，若未設定則預設為 3000
const TEACHER_KEY = process.env.TEACHER_KEY || 'change-me-teacher-key'; // 從環境變數讀取老師重設密碼 TEACHER_KEY
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || ''; // 從環境變數讀取允許跨網域連線的來源網址（例如 GitHub Pages）

// 解析 ALLOW_ORIGIN 環境變數（支援單一網址或以逗號分隔的多個網址）
const allowedOrigins = ALLOW_ORIGIN // 取出 ALLOW_ORIGIN 字串
  .split(',') // 依逗號切割成網址陣列
  .map((origin) => origin.trim()) // 去除每個網址前後多餘的空白字元
  .filter(Boolean); // 過濾掉空字串

// 建立 Socket.IO 伺服器並設定 CORS 跨網域政策
const io = new Server(server, { // 將 HTTP 伺服器交給 Socket.IO 管理即時連線
  cors: { // 設定跨網域資源共用規則
    origin: (origin, callback) => { // 動態驗證連線來源網址
      if (!origin) return callback(null, true); // 同源請求或無 origin 標頭時直接允許
      if (allowedOrigins.length === 0) return callback(null, true); // 未設定 ALLOW_ORIGIN 時預設允許連線
      if (allowedOrigins.includes(origin)) return callback(null, true); // 來源在允許清單內則允許連線
      return callback(new Error('Not allowed by CORS')); // 其餘未授權來源則拒絕連線
    }, // 結束 origin 驗證函式
    methods: ['GET', 'POST'], // 允許的 HTTP 請求方法
  }, // 結束 cors 設定
}); // 結束 new Server

// 若有設定 ALLOW_ORIGIN，為符合條件的 HTTP 請求加上 CORS 回應標頭
app.use((req, res, next) => { // 註冊 Express 中介軟體
  const requestOrigin = req.headers.origin; // 取得請求標頭中的 Origin
  if (requestOrigin && allowedOrigins.includes(requestOrigin)) { // 若來源網址在允許清單中
    res.setHeader('Access-Control-Allow-Origin', requestOrigin); // 設定允許跨網域的來源網址
    res.setHeader('Vary', 'Origin'); // 標示回應會隨 Origin 標頭而不同
  } // 結束條件判斷
  next(); // 繼續執行下一個中介軟體或路由
}); // 結束中介軟體註冊

const publicDir = path.join(__dirname, 'public'); // 組合出 public 資料夾的完整路徑
app.use(express.static(publicDir)); // 設定 Express 提供 public 資料夾內的靜態網頁與資源檔

const TOTAL_QUESTIONS = 6; // 遊戲總題數設定為 6 題
const COORD_MIN = -500; // 3D 場景 X、Z 座標允許的最小值
const COORD_MAX = 500; // 3D 場景 X、Z 座標允許的最大值
const CHARACTER_MIN = 0; // 角色編號允許的最小值
const CHARACTER_MAX = 20; // 角色編號允許的最大值

let roundStartTime = Date.now(); // 記錄目前這一局開始的伺服器時間戳記（毫秒）
let finishCounter = 0; // 記錄本局目前完成六題全對的人數計數器
const players = new Map(); // 用記憶體中的 Map 儲存所有線上玩家狀態（鍵值為 socket.id）

// 將數值限制在 [min, max] 範圍內，若非有效數字則回傳 fallback
function clampNumber(value, min, max, fallback) { // 定義數值範圍檢查函式
  const num = Number(value); // 將傳入值轉為數字
  if (!Number.isFinite(num)) return fallback; // 若為 NaN 或無限大則回傳預設值
  if (num < min) return min; // 低於最小值則限制為最小值
  if (num > max) return max; // 高於最大值則限制為最大值
  return num; // 回傳合法範圍內的數值
} // 結束 clampNumber 函式

// 清理玩家暱稱並限制長度最多 12 個字元
function sanitizeNickname(rawName) { // 定義暱稱清理函式
  if (typeof rawName !== 'string') return '玩家'; // 若不是字串則使用預設暱稱
  const trimmed = rawName.trim(); // 移除前後空白
  if (!trimmed) return '玩家'; // 若去除空白後為空字串則使用預設暱稱
  const chars = Array.from(trimmed); // 以字元陣列拆分，避免中文字或 emoji 被截斷
  return chars.slice(0, 12).join(''); // 最多保留 12 個字元後組回字串
} // 結束 sanitizeNickname 函式

// 產生目前記憶體中的排行榜陣列（依完成狀態、完成順序、答對題數與首答對題數排序）
function buildLeaderboard() { // 定義排行榜建構函式
  const list = []; // 建立排行榜暫存陣列
  for (const player of players.values()) { // 走訪所有連線中的玩家
    if (!player.joined) continue; // 尚未送出 join 的玩家不列入排行榜
    list.push({ // 將玩家排行資料加入陣列
      id: player.id, // 玩家連線 ID
      nickname: player.nickname, // 玩家暱稱
      characterId: player.characterId, // 角色編號
      correctCount: player.correctCount, // 答對題數
      firstTryCount: player.firstTryCount, // 第一次就答對題數
      completed: player.completed, // 是否已完成六題全對
      finishOrder: player.finishOrder, // 完成順序（未完成為 null）
      elapsedMs: player.elapsedMs, // 完成用時毫秒數（未完成為 null）
    }); // 結束 push
  } // 結束 for 迴圈

  list.sort((a, b) => { // 排序排行榜資料
    if (a.completed && b.completed) { // 若兩人都已完成六題全對
      return (a.finishOrder ?? Infinity) - (b.finishOrder ?? Infinity); // 完成順序較早者排前面
    } // 結束兩者皆完成判斷
    if (a.completed && !b.completed) return -1; // 已完成者排在未完成者前面
    if (!a.completed && b.completed) return 1; // 未完成者排在已完成者後面
    if (b.correctCount !== a.correctCount) { // 皆未完成時先比較答對題數
      return b.correctCount - a.correctCount; // 答對題數較多者排前面
    } // 結束答對題數比較
    if (b.firstTryCount !== a.firstTryCount) { // 答對題數相同時比較第一次就答對題數
      return b.firstTryCount - a.firstTryCount; // 第一次就答對題數較多者排前面
    } // 結束首答對題數比較
    return (a.joinedAt || 0) - (b.joinedAt || 0); // 皆相同時依較早加入者排前面
  }); // 結束 sort

  return list; // 回傳排序後的排行榜陣列
} // 結束 buildLeaderboard 函式

// 廣播最新排行榜給所有已連線的玩家
function broadcastRank() { // 定義廣播排行榜函式
  io.emit('rank', buildLeaderboard()); // 發送 'rank' 事件與最新排行榜資料
} // 結束 broadcastRank 函式

// 監聽客戶端連線事件
io.on('connection', (socket) => { // 當有客戶端連上 Socket.IO 時觸發
  console.log(`[連線] ${socket.id}`); // 在終端機顯示連線 ID

  players.set(socket.id, { // 在記憶體 Map 中建立該玩家的初始資料
    id: socket.id, // 連線 ID
    joined: false, // 是否已完成 join
    joinedAt: Date.now(), // 加入時間戳記
    nickname: '玩家', // 預設暱稱
    characterId: 0, // 預設角色編號
    x: 0, // 預設 X 座標
    z: 0, // 預設 Z 座標
    facing: 0, // 預設面向角度
    correctCount: 0, // 答對題數
    firstTryCount: 0, // 第一次就答對題數
    completed: false, // 是否六題全對
    finishOrder: null, // 完成順序
    elapsedMs: null, // 完成用時（毫秒）
  }); // 結束 players.set

  socket.emit('rank', buildLeaderboard()); // 立即將目前排行榜傳給剛連線的玩家

  // 處理 join 事件：接收暱稱與角色編號並加入遊戲
  socket.on('join', (payload = {}) => { // 監聽 'join' 事件
    const player = players.get(socket.id); // 取得目前玩家資料
    if (!player) return; // 若找不到資料則結束

    const data = payload && typeof payload === 'object' ? payload : {}; // 確保 payload 為物件
    player.nickname = sanitizeNickname(data.nickname); // 檢查並限制暱稱最多 12 個字
    player.characterId = Math.round( // 角色編號取整數
      clampNumber(data.characterId, CHARACTER_MIN, CHARACTER_MAX, 0) // 限制角色編號範圍
    ); // 結束 characterId 設定
    player.joined = true; // 標記玩家已正式加入
    player.joinedAt = Date.now(); // 更新加入時間

    console.log(`[加入] ${player.nickname} (角色 ${player.characterId}, ${socket.id})`); // 印出加入紀錄
    broadcastRank(); // 玩家加入後廣播最新排行榜
  }); // 結束 join 事件監聽

  // 處理 move 事件：更新玩家的 x、z 座標與面向
  socket.on('move', (payload = {}) => { // 監聽 'move' 事件
    const player = players.get(socket.id); // 取得目前玩家資料
    if (!player || !player.joined) return; // 尚未加入的玩家不處理移動

    const data = payload && typeof payload === 'object' ? payload : {}; // 確保 payload 為物件
    player.x = clampNumber(data.x, COORD_MIN, COORD_MAX, player.x); // 檢查 X 座標範圍
    player.z = clampNumber(data.z, COORD_MIN, COORD_MAX, player.z); // 檢查 Z 座標範圍
    player.facing = clampNumber(data.facing, -Math.PI * 4, Math.PI * 4, player.facing); // 檢查面向角度範圍
  }); // 結束 move 事件監聽

  // 處理 progress 事件：更新答對題數與第一次就答對題數，六題全對時用伺服器時間記錄完成順序與用時
  socket.on('progress', (payload = {}) => { // 監聽 'progress' 事件
    const player = players.get(socket.id); // 取得目前玩家資料
    if (!player || !player.joined) return; // 尚未加入的玩家不處理進度

    const data = payload && typeof payload === 'object' ? payload : {}; // 確保 payload 為物件
    const safeCorrect = Math.round( // 答對題數取整數
      clampNumber(data.correctCount, 0, TOTAL_QUESTIONS, player.correctCount) // 限制在 0 ~ 6 題之間
    ); // 結束 safeCorrect
    const safeFirstTry = Math.round( // 第一次就答對題數取整數
      clampNumber(data.firstTryCount, 0, safeCorrect, player.firstTryCount) // 限制在 0 ~ 答對題數之間
    ); // 結束 safeFirstTry

    player.correctCount = safeCorrect; // 更新答對題數
    player.firstTryCount = safeFirstTry; // 更新第一次就答對題數

    if (player.correctCount >= TOTAL_QUESTIONS && !player.completed) { // 若達成六題全對且尚未記錄完成
      const nowServerTime = Date.now(); // 取得目前伺服器時間戳記（毫秒）
      finishCounter += 1; // 完成人數加 1，作為完成順序
      player.completed = true; // 標記已完成六題全對
      player.finishOrder = finishCounter; // 記錄完成順序
      player.elapsedMs = Math.max(0, nowServerTime - roundStartTime); // 用伺服器時間計算完成用時（毫秒）
      console.log(`[完成] ${player.nickname} 第 ${player.finishOrder} 名完成，用時 ${player.elapsedMs} ms`); // 印出完成紀錄
    } // 結束六題全對判斷

    broadcastRank(); // 進度更新後廣播最新排行榜
  }); // 結束 progress 事件監聽

  // 處理 reset 事件：驗證環境變數 TEACHER_KEY 後清空本局並開啟新一局
  socket.on('reset', (payload = {}) => { // 監聽 'reset' 事件
    const data = typeof payload === 'string' // 若直接傳入字串密碼
      ? { key: payload } // 轉為物件格式
      : (payload && typeof payload === 'object' ? payload : {}); // 否則確保為物件

    if (typeof data.key !== 'string' || data.key !== TEACHER_KEY) { // 檢查密碼是否與 TEACHER_KEY 相符
      socket.emit('resetResult', { ok: false, message: '密碼錯誤，無法重設遊戲' }); // 回覆密碼錯誤
      return; // 中止重設
    } // 結束密碼驗證

    roundStartTime = Date.now(); // 重設本局開始時間為目前伺服器時間
    finishCounter = 0; // 重設完成順序計數器

    for (const player of players.values()) { // 清空所有在線玩家的答題與完成紀錄
      player.correctCount = 0; // 重設答對題數
      player.firstTryCount = 0; // 重設第一次就答對題數
      player.completed = false; // 重設完成狀態
      player.finishOrder = null; // 清空完成順序
      player.elapsedMs = null; // 清空完成用時
    } // 結束重設迴圈

    console.log('[重設] 老師已重設遊戲並開啟新一局'); // 印出重設紀錄
    io.emit('roundReset', { roundStartTime }); // 通知所有玩家新一局開始
    socket.emit('resetResult', { ok: true, message: '已成功清空並開啟新一局' }); // 回覆老師重設成功
    broadcastRank(); // 廣播清空後的最新排行榜
  }); // 結束 reset 事件監聽

  // 處理玩家斷線事件
  socket.on('disconnect', () => { // 當玩家斷線時觸發
    const player = players.get(socket.id); // 取得玩家資料
    const hadJoined = player?.joined; // 記錄是否曾加入遊戲
    console.log(`[離線] ${player?.nickname || '未加入'} (${socket.id})`); // 印出離線紀錄
    players.delete(socket.id); // 從記憶體 Map 移除該玩家
    if (hadJoined) { // 若曾加入過遊戲
      broadcastRank(); // 廣播最新排行榜
    } // 結束判斷
  }); // 結束 disconnect 事件監聽
}); // 結束 io.on('connection')

// 每 0.1 秒（100 毫秒）將所有已加入玩家的位置廣播給大家
setInterval(() => { // 建立每 100ms 執行一次的定時器
  const positions = []; // 建立本週期位置陣列
  for (const player of players.values()) { // 走訪所有線上玩家
    if (!player.joined) continue; // 尚未加入的玩家不廣播位置
    positions.push({ // 加入玩家位置資訊
      id: player.id, // 玩家 ID
      nickname: player.nickname, // 玩家暱稱
      characterId: player.characterId, // 角色編號
      x: player.x, // X 座標
      z: player.z, // Z 座標
      facing: player.facing, // 面向
    }); // 結束 push
  } // 結束迴圈
  io.emit('positions', positions); // 廣播 'positions' 事件給所有連線者
}, 100); // 每 100 毫秒（0.1 秒）執行一次

// 啟動伺服器並監聽指定的 PORT
server.listen(PORT, () => { // 啟動 HTTP 與 Socket.IO 伺服器
  console.log(`伺服器已啟動：http://localhost:${PORT}`); // 輸出啟動成功訊息
}); // 結束 server.listen