// ==UserScript==
// @name         at38.cn 歌单自动播放+下载（智能匹配+时长过滤+QQ源优先）
// @namespace    http://tampermonkey.net/
// @version      2.8
// @description  上传歌单，优先选择QQ音乐源中匹配度最高且时长达标的歌曲进行播放下载
// @author       You
// @match        *://*.at38.cn/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_download
// @grant        GM_xmlhttpRequest
// @connect      at38.cn
// @connect      qq.com
// @connect      kugou.com
// @connect      netease.com
// @connect      kuwo.cn
// @connect      migu.cn
// ==/UserScript==

(function() {
    'use strict';

    // ================= 配置区 =================
    const CONFIG = {
        resultItem: '.music-card',
        audioSelector: 'audio',
        playTime: 10,                    // 播放多少秒后切歌/下载
        maxWaitTime: 20000,              // 播放超时时间
        minMatchScore: 40,               // 最低匹配及格线
        minDurationSec: 60,              // 最短歌曲时长（秒），低于此值视为试听残缺
        maxCandidatesToCheck: 8          // 最多向下检测几个候选者的时长（防止卡死）
    };

    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    // ================= 核心入口 =================
    async function init() {
        const urlParams = new URLSearchParams(window.location.search);
        const keyword = urlParams.get('keyword');

        if (keyword) {
            await handleResultPage(keyword);
        } else {
            createUploadUI();
        }
    }

    // ----------------- 首页：上传歌单 -----------------
    function createUploadUI() {
        const currentPlaylist = GM_getValue('playlist', []);
        if (currentPlaylist.length > 0) {
            if (confirm('检测到有未播放完的歌单，是否继续播放？(取消则重新上传)')) {
                playNextSong();
                return;
            } else {
                GM_deleteValue('playlist');
                GM_deleteValue('currentIndex');
            }
        }

        const panel = document.createElement('div');
        panel.style.cssText = 'position:fixed; top:20px; right:20px; z-index:9999; background:#fff; padding:20px; border:1px solid #ccc; border-radius:10px; box-shadow:0 4px 12px rgba(0,0,0,0.1);';
        panel.innerHTML = `
            <h3 style="margin:0 0 10px; font-size:16px;">🎵 歌单自动播放 + 下载</h3>
            <input type="file" id="playlist-upload" accept=".txt,.csv" />
            <p style="font-size:12px; color:#666; margin:5px 0 0; line-height:1.5;">
                <b>TXT格式：</b>歌名-歌手<br>
                <b>CSV格式：</b>第一列歌名，第二列歌手<br>
                策略：优先 QQ源，自动过滤短于 ${CONFIG.minDurationSec} 秒的残缺音频
            </p>
        `;
        document.body.appendChild(panel);

        document.getElementById('playlist-upload').addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            try {
                const songs = await parseFile(file);
                if (songs.length > 0) {
                    GM_setValue('playlist', songs);
                    GM_setValue('currentIndex', 0);
                    playNextSong();
                } else {
                    alert('未能从文件中解析出有效的歌曲信息！');
                }
            } catch (err) {
                console.error('读取文件失败:', err);
                alert('读取文件失败，请检查文件格式！');
            }
        });
    }

    // ================= 文件解析 =================
    async function parseFile(file) {
        const arrayBuffer = await file.arrayBuffer();
        let text = new TextDecoder('utf-8').decode(arrayBuffer);
        if (text.includes('�')) {
            text = new TextDecoder('gbk').decode(arrayBuffer);
        }

        const lines = text.replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(l => l);
        const songs = [];

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.includes(',') || line.includes('\t')) {
                if (i === 0 && (line.includes('歌名') || line.includes('歌曲') || line.includes('歌手'))) continue;
                const parts = line.split(/[,\t]/).map(p => p.replace(/^["']|["']$/g, '').trim());
                if (parts[0]) songs.push({ title: parts[0], artist: parts[1] || '', keyword: parts[1] ? `${parts[0]} ${parts[1]}` : parts[0] });
            } else {
                const match = line.match(/^(.+?)\s*[-–—]\s*(.+)$/);
                if (match) {
                    songs.push({ title: match[1].trim(), artist: match[2].trim(), keyword: `${match[1].trim()} ${match[2].trim()}` });
                } else {
                    songs.push({ title: line, artist: '', keyword: line });
                }
            }
        }
        return songs;
    }

    // ----------------- 跳转搜索 -----------------
    function playNextSong() {
        const playlist = GM_getValue('playlist', []);
        const index = GM_getValue('currentIndex', 0);

        if (index >= playlist.length) {
            alert('🎉 全部歌曲处理完毕！');
            GM_deleteValue('playlist');
            GM_deleteValue('currentIndex');
            return;
        }

        const songItem = playlist[index];
        let searchKeyword = typeof songItem === 'string' ? songItem : (songItem.keyword || `${songItem.title} ${songItem.artist}`.trim());

        console.log(`正在搜索第 ${index + 1}/${playlist.length} 首: ${searchKeyword}`);
        GM_setValue('currentIndex', index + 1);
        window.location.href = `https://www.at38.cn/?keyword=${encodeURIComponent(searchKeyword)}`;
    }

    // ----------------- 搜索结果页：打分、优先级排序、静默查时长 -----------------
    async function handleResultPage(keyword) {
        addStopButton();

        const playlist = GM_getValue('playlist', []);
        const currentIndex = GM_getValue('currentIndex', 1) - 1;
        const currentItem = playlist[currentIndex];

        let targetTitle = keyword;
        let targetArtist = '';

        if (currentItem && typeof currentItem === 'object') {
            targetTitle = currentItem.title;
            targetArtist = currentItem.artist;
        } else if (currentItem && typeof currentItem === 'string') {
            const parts = currentItem.split(' ');
            targetTitle = parts[0];
            targetArtist = parts.slice(1).join(' ');
        }

        console.log(`===== [at38调试] 开始处理歌曲 =====`);
        console.log(`目标: ${targetTitle} - ${targetArtist}`);

        const allCards = await waitForCards();
        if (allCards.length === 0) {
            console.warn(`未找到 "${keyword}" 的任何结果，跳过`);
            await sleep(1000);
            playNextSong();
            return;
        }

        // 1. 计算得分、判断是否QQ源，并收集及格候选
        let candidates = [];
        for (const card of allCards) {
            const audio = card.querySelector(CONFIG.audioSelector);
            if (!audio) continue;

            const realInfo = extractSongInfoFromCard(card);
            const score = calculateMatchScore(targetTitle, targetArtist, realInfo.songName, realInfo.artistName);
            const isQQ = checkIsQQSource(card); // 新增：判断是否QQ源

            if (score >= CONFIG.minMatchScore) {
                candidates.push({ card, audio, info: realInfo, score, isQQ });
            }
        }

        // 2. 排序规则：优先QQ源，其次按分数降序
        candidates.sort((a, b) => {
            if (a.isQQ && !b.isQQ) return -1;
            if (!a.isQQ && b.isQQ) return 1;
            return b.score - a.score;
        });

        console.log(`共找到 ${candidates.length} 个及格候选，已按 [QQ源 -> 匹配分] 排序。`);

        let selectedCard = null;
        let selectedInfo = null;
        let selectedAudio = null;

        // 3. 依次向下检测时长，遇到第一个达标的就锁定
        let checkCount = 0;
        for (const cand of candidates) {
            if (checkCount >= CONFIG.maxCandidatesToCheck) {
                console.log(`已达到最大候选检测数量 (${CONFIG.maxCandidatesToCheck})，停止检测。`);
                break;
            }
            checkCount++;

            const sourceTag = cand.isQQ ? '🟢[QQ源]' : '⚪[其他源]';
            console.log(`🔎 检查候选 ${sourceTag} [得分:${cand.score}] "${cand.info.songName} - ${cand.info.artistName}" ...`);

            // 静默获取真实时长
            const isLongEnough = await checkRealDuration(cand.audio.src, CONFIG.minDurationSec);

            if (isLongEnough) {
                console.log(`   -> ✅ 时长合格，锁定此版本！`);
                selectedCard = cand.card;
                selectedInfo = cand.info;
                selectedAudio = cand.audio;
                break; // 找到了最优先且合格的，跳出循环
            } else {
                console.log(`   -> ❌ 时长不足 (低于 ${CONFIG.minDurationSec}秒)，抛弃，看下一个候选。`);
            }
        }

        // 如果遍历完候选都没找到合格的
        if (!selectedCard) {
            console.warn(`[跳过] 所有高分候选均为残缺/试听版，放弃本首歌: ${keyword}`);
            await sleep(1000);
            playNextSong();
            return;
        }

        console.log(`🏆 最终选中: ${selectedInfo.songName} - ${selectedInfo.artistName} (得分: ${candidates.find(c=>c.card===selectedCard)?.score})`);

        // 4. 播放
        await playForDuration(selectedAudio, CONFIG.playTime);

        // 5. 下载
        downloadAudio(selectedAudio.src, selectedInfo.songName, selectedInfo.artistName);

        // 6. 切歌
        await sleep(1000);
        playNextSong();
    }

    // ================= 辅助判断：是否 QQ 音乐源 =================
    function checkIsQQSource(card) {
        const text = (card.innerText || card.textContent || '').toLowerCase();
        // 兼容 "来源: QQ音乐"、"QQ音乐" 甚至小写
        return text.includes('qq音乐') || card.querySelector('[data-type="qq"]') !== null;
    }

    // ================= 核心：静默检查音频真实时长 =================
    function checkRealDuration(src, minSec) {
        return new Promise((resolve) => {
            if (!src) return resolve(false);

            const tempAudio = new Audio();
            tempAudio.preload = 'metadata'; // 只加载元数据，不下载全部
            tempAudio.src = src;

            let resolved = false;
            const finish = (result) => {
                if (!resolved) {
                    resolved = true;
                    tempAudio.remove(); // 清理
                    resolve(result);
                }
            };

            // 兜底超时：如果3秒还加载不出元数据，当作合格放行，交给后续播放器判断
            const timer = setTimeout(() => {
                console.warn('   -> ⚠️ 获取元数据超时，默认放行。');
                finish(true);
            }, 3000);

            tempAudio.onloadedmetadata = () => {
                clearTimeout(timer);
                const dur = tempAudio.duration;
                // 如果有真实时长，且短于设定值，则失败
                if (dur && isFinite(dur) && dur < minSec) {
                    finish(false);
                } else {
                    finish(true);
                }
            };

            tempAudio.onerror = () => {
                clearTimeout(timer);
                console.warn('   -> ⚠️ 音频源加载失败(可能跨域拦截)，默认放行。');
                finish(true);
            };
        });
    }

    // 轮询等待卡片
    async function waitForCards(timeoutMs = 10000) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            const cards = document.querySelectorAll(CONFIG.resultItem);
            if (cards.length > 0) return cards;
            await sleep(500);
        }
        return document.querySelectorAll(CONFIG.resultItem);
    }

    // ================= 匹配算法 =================
    function calculateMatchScore(targetTitle, targetArtist, realTitle, realArtist) {
        let score = 0;
        const clean = (s) => (s || '').replace(/[\s()（）\[\]【】]/g, '').toLowerCase();

        const tTitle = clean(targetTitle);
        const tArtist = clean(targetArtist);
        const rTitle = clean(realTitle);
        const rArtist = clean(realArtist);

        if (rTitle === tTitle) score += 100;
        else if (rTitle.includes(tTitle) || tTitle.includes(rTitle)) score += 60;

        if (tArtist) {
            if (rArtist === tArtist) score += 80;
            else if (rArtist.includes(tArtist) || tArtist.includes(rArtist)) score += 40;
        }
        return score;
    }

    // ================= 提取网页真实信息 =================
    function extractSongInfoFromCard(card) {
        let songName = '';
        let artistName = '';

        const cardText = card.innerText || card.textContent || '';
        const lines = cardText.split('\n').map(l => l.trim()).filter(l => l);

        const titleEl = card.querySelector('[title]');
        if (titleEl && titleEl.getAttribute('title').trim()) {
            songName = titleEl.getAttribute('title').trim();
        } else if (lines.length > 0) {
            songName = lines[0];
        }

        let artistMatch = cardText.match(/歌手[:：]\s*([^|]+)/);
        if (artistMatch) {
            artistName = artistMatch[1].trim();
        } else {
            if (lines.length > 1) {
                const secondLine = lines[1];
                artistName = secondLine.split(/专辑[:：]|来源[:：]|\|/)[0].trim();
            }
            if (!artistName || artistName.length > 20) {
                const fallbackMatch = songName.match(/(.+?)\s*-\s*(.+)/);
                if (fallbackMatch) {
                    songName = fallbackMatch[1].trim();
                    artistName = fallbackMatch[2].trim();
                } else if (!artistName || artistName.length > 20) {
                    artistName = '未知歌手';
                }
            }
        }

        const clean = (str) => str.replace(/[\\/:*?"<>|]/g, '_').trim();
        return {
            songName: clean(songName) || '未知歌曲',
            artistName: clean(artistName) || '未知歌手'
        };
    }

    // 精确控制播放时长
    function playForDuration(audio, seconds) {
        return new Promise((resolve) => {
            let fallbackTimer = setTimeout(() => {
                audio.pause();
                console.warn('⏱️ 播放超时，强行切歌');
                resolve();
            }, CONFIG.maxWaitTime);

            const onTimeUpdate = () => {
                if (audio.currentTime >= seconds) {
                    audio.pause();
                    audio.removeEventListener('timeupdate', onTimeUpdate);
                    clearTimeout(fallbackTimer);
                    resolve();
                }
            };

            audio.addEventListener('timeupdate', onTimeUpdate);
            audio.volume = 0.3;
            audio.play().catch(e => {
                console.warn('播放被拦截或失败:', e);
                clearTimeout(fallbackTimer);
                resolve();
            });
        });
    }

    // ================= 下载核心 =================
    async function downloadAudio(src, songName, artistName) {
        if (!src) return;
        const filename = `${songName} - ${artistName}.mp3`;
        console.log(`[下载] 开始处理: ${filename}，源: ${src.slice(0, 80)}`);

        try {
            if (src.startsWith('blob:')) {
                await downloadBlobSource(src, filename);
            } else if (src.startsWith('http')) {
                await downloadHttpSource(src, filename);
            } else {
                console.warn('[下载] 未知的 src 协议，跳过:', src);
            }
        } catch (err) {
            console.error('[下载] 失败:', filename, err);
        }
    }

    async function downloadBlobSource(blobUrl, filename) {
        const blob = await fetch(blobUrl).then(r => r.blob());
        const objectUrl = URL.createObjectURL(blob);
        await tryGMDownload(objectUrl, filename, true);
    }

    async function downloadHttpSource(url, filename) {
        try {
            await tryGMDownload(url, filename, false);
        } catch (err) {
            console.warn('[下载] 直链失败，尝试 fetch+blob 兜底', err);
            const blob = await gmFetchBlob(url);
            const objectUrl = URL.createObjectURL(blob);
            await tryGMDownload(objectUrl, filename, true);
        }
    }

    function tryGMDownload(url, filename, saveAs) {
        return new Promise((resolve, reject) => {
            GM_download({
                url: url,
                name: filename,
                saveAs: saveAs,
                onload: () => {
                    console.log('[下载] 完成:', filename);
                    resolve();
                },
                onerror: (e) => reject(e),
                ontimeout: () => reject(new Error('下载超时'))
            });
        });
    }

    function gmFetchBlob(url) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: url,
                responseType: 'blob',
                onload: (res) => resolve(res.response),
                onerror: () => reject(new Error('GM_xmlhttpRequest 失败')),
                ontimeout: () => reject(new Error('GM_xmlhttpRequest 超时'))
            });
        });
    }

    // ----------------- 停止按钮 -----------------
    function addStopButton() {
        const stopBtn = document.createElement('button');
        stopBtn.textContent = '⏹️ 停止并清空歌单';
        stopBtn.style.cssText = 'position:fixed; top:10px; left:50%; transform:translateX(-50%); z-index:99999; padding:8px 15px; background:#ff4d4f; color:white; border:none; border-radius:5px; cursor:pointer; opacity:0.8;';
        stopBtn.onclick = () => {
            GM_deleteValue('playlist');
            GM_deleteValue('currentIndex');
            window.location.href = 'https://www.at38.cn/';
        };
        document.body.appendChild(stopBtn);
    }

    window.addEventListener('load', init);
})();