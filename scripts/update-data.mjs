import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { opponentChampion } from "./matchup.mjs";
import { riotRouting, matchRegionForId } from "./riot-routing.mjs";

const ACCOUNT_REGION = "asia";
const MATCH_REGION = "sea";
const PLATFORM_REGION = "vn2";
const MATCH_COUNT_PER_QUEUE = Number(process.env.MATCH_COUNT_PER_QUEUE || 50);
const HISTORY_START_YEAR = Number(process.env.HISTORY_START_YEAR || 2022);
const HISTORICAL_MATCH_COUNT_PER_QUEUE = Number(process.env.HISTORICAL_MATCH_COUNT_PER_QUEUE || 20);
const ENRICH_MISSING_MATCH_LIMIT = Number(process.env.ENRICH_MISSING_MATCH_LIMIT || 160);
const HISTORICAL_BACKFILL = process.env.HISTORICAL_BACKFILL !== "false";
const RECENT_MATCH_LIMIT = Number(process.env.RECENT_MATCH_LIMIT || 20);
const RIOT_REQUEST_DELAY_MS = Number(process.env.RIOT_REQUEST_DELAY_MS || 1250);
const ROLE_QUEST_REFRESH_PER_QUEUE = 3;
const ROLE_QUEST_START = Date.UTC(2026, 0, 7);
const RANKED_QUEUES = [420, 440];
const MATCH_STAT_VERSION = 2;
const OUTPUT_PATH = path.resolve("data/rift-lab.json");
const EXISTING_DATA_URL = process.env.EXISTING_DATA_URL || "https://gennnnnnnnn.github.io/a1esports/data/rift-lab.json";
const USE_SAMPLE = process.argv.includes("--sample");

const TRACKED_PLAYERS = [
  { name: "Road to the Top#A1E", riotName: "Road to the Top", tag: "A1E", puuid: "1Eg1doQnS4_-9SmgjzXlgX4287ZTxPuGTRJandjanA_MaL2jKmfN5JKJLt3PEQyfnp5JonNCzFq6XA" },
  { name: "Vua B\u1ecbp Gia Lai#7777", riotName: "Vua B\u1ecbp Gia Lai", tag: "7777", puuid: "quikm4KaBZslNiaBHq5dZ78Jt6RTgxk5srZvREz2vYFT3pWXwMrRx_EojcPOS9Qt-mObXuh_ghwZig" },
  { name: "Tian laoshi#2252", riotName: "Tian laoshi", tag: "2252", puuid: "Qq7Z3u41ld_Ky3HhUi_6qinnzfbZWHGyNDlr-nxBZuXrQ3eRSKQAh1GFt4Ikq6bgoN0LXZR_quDOeA" },
  { name: "H\u1ed1c V\u0103n Tr\u01b0\u1edfng#1207", riotName: "H\u1ed1c V\u0103n Tr\u01b0\u1edfng", tag: "1207", puuid: "TQi4p1Kii4HP8iDJ8my7JUagyXA74akdQ2FJ5iZYL1oYNe-u8L8e5-SZO4fpLK1Lgj8_zcH-RALFDA" },
  { name: "HoangLiuMu#2252", riotName: "HoangLiuMu", tag: "2252", puuid: "Bb1ueS5xG3MOjaMi7QkWYNX_AyJYH3XtEsIyBuirAMDy8mGP6yEbagyDVsztZ7l10pJpxGXhB0DbQw" },
  { name: "25 Tu\u1ed5i L\u1ea5y V\u1ee3#1207", riotName: "25 Tu\u1ed5i L\u1ea5y V\u1ee3", tag: "1207", puuid: "Shq4Ybs0LFzGqxSLIKBCV0-ndBiYz733bAC2TnGGuO1ueLS-OqoXfHZMwIq1KxwHaTT1yX-yH6e6Eg" },
  { name: "\u0110\u1ea5uT\u00f4nC\u01b0\u1eddngGi\u1ea3#skepy", riotName: "\u0110\u1ea5uT\u00f4nC\u01b0\u1eddngGi\u1ea3", tag: "skepy", puuid: "eGuPe1i0dvJoKRjEJOeNVJ7AUwNKRaO4vk0rzEHoO5QbmObQ12cxiQ8hc6hW_9xswC-bHGUQjE21Ug" },
  { name: "\u0110\u00e9o ch\u01a1i Aram#6887", riotName: "\u0110\u00e9o ch\u01a1i Aram", tag: "6887", puuid: "cxXHRBwkAK4lrYCKZxNAfsvYSMtQDo4QF8ZLGVCUrVpIDt-Nwxrqhs5YS6FL7YkZOnZGYoeDCX8afg" },
  { name: "ANTI BORNG#1152", riotName: "ANTI BORNG", tag: "1152" },
  { name: "Jinbe#2303", riotName: "Jinbe", tag: "2303" }
];

const SAMPLE_DATA_PATH = path.resolve("data/sample-rift-lab.json");
const RIOT_API_KEY = process.env.RIOT_API_KEY || "";
let enrichMissingRemaining = ENRICH_MISSING_MATCH_LIMIT;
let nextRiotRequestAt = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  if (USE_SAMPLE) {
    await writeJson(OUTPUT_PATH, await loadSampleData());
    console.log(`Wrote sample data to ${OUTPUT_PATH}`);
    return;
  }

  if (!RIOT_API_KEY.startsWith("RGAPI-")) {
    throw new Error("Missing or invalid RIOT_API_KEY. Add it as a GitHub Actions repository secret.");
  }

  const data = await buildRiftLabData();
  await writeJson(OUTPUT_PATH, data);
  console.log(`Wrote live Riot data to ${OUTPUT_PATH}`);
}

async function buildRiftLabData() {
  const matchDetailCache = new Map();
  const existingData = await loadExistingData();
  const matchesByKey = new Map();
  const players = [];

  for (const match of existingData.matches || []) {
    const key = matchRowKey(match);
    if (key) matchesByKey.set(key, match);
  }

  for (const tracked of TRACKED_PLAYERS) {
    const existingPlayer = existingPlayerSnapshot(existingData, tracked);
    console.log(`Refreshing ${tracked.name} by PUUID`);
    let account;
    try {
      account = await resolveTrackedAccount(tracked, existingPlayer);
    } catch (error) {
      if (!isRiotNotFound(error)) throw error;

      if (existingPlayer) {
        console.warn(`${tracked.name}: account not found by PUUID; retaining last deployed player snapshot.`);
        players.push(existingPlayer);
        refreshExistingMatchIdentity(matchesByKey, existingPlayer, existingPlayer);
      } else {
        console.warn(`${tracked.name}: account not found and no deployed snapshot exists; skipping player.`);
      }
      continue;
    }

    const resolvedTracked = {
      ...tracked,
      riotName: account.gameName || tracked.riotName,
      tag: account.tagLine || tracked.tag,
      puuid: account.puuid || tracked.puuid || existingPlayer?.puuid || ""
    };
    const nameHistory = updatedNameHistory(existingPlayer, resolvedTracked);
    const player = await buildPlayer(resolvedTracked, resolvedTracked.puuid, nameHistory);
    players.push(player);
    refreshExistingMatchIdentity(matchesByKey, player, existingPlayer);

    const playerMatches = await fetchPlayerMatches(player, matchDetailCache, matchesByKey);
    mergeMatches(matchesByKey, playerMatches);

    const historicalMatches = await fetchHistoricalMatches(player, matchDetailCache, matchesByKey);
    mergeMatches(matchesByKey, historicalMatches);
  }

  const trackedNames = new Set(players.map((player) => player.name));
  const matches = [...matchesByKey.values()]
    .filter((match) => trackedNames.has(match.player))
    .sort((a, b) => new Date(b.gameStart).getTime() - new Date(a.gameStart).getTime());

  const summaryRows = buildSummaryRows(players, matches);
  const latestNotes = buildLatestNotes(players, matches);

  return {
    updatedAt: new Date().toISOString(),
    source: {
      provider: "GitHub Actions",
      accountRegion: ACCOUNT_REGION,
      matchRegion: players.some((player) => riotRouting(player).matchRegion !== MATCH_REGION) ? "mixed" : MATCH_REGION,
      platformRegion: players.some((player) => riotRouting(player).platformRegion !== PLATFORM_REGION) ? "mixed" : PLATFORM_REGION,
      platformRegions: [...new Set(players.map((player) => riotRouting(player).platformRegion))],
      rankedQueues: RANKED_QUEUES,
      recentMatchLimit: RECENT_MATCH_LIMIT,
      historyStartYear: HISTORY_START_YEAR,
      historicalBackfill: HISTORICAL_BACKFILL,
      historicalMatchCountPerQueue: HISTORICAL_MATCH_COUNT_PER_QUEUE,
      matchStatVersion: MATCH_STAT_VERSION
    },
    players,
    nameChanges: buildNameChanges(players),
    summaryRows,
    latestNotes,
    matches,
    lpHistory: Array.isArray(existingData.lpHistory) ? existingData.lpHistory : [],
    metrics: {
      trackedPlayers: players.length,
      importedMatches: matches.length,
      bestRecent: bestRecentText(summaryRows),
      highestSolo: highestRankText(players, "solo"),
      highestFlex: highestRankText(players, "flex"),
      worstSolo: worstSoloText(players)
    }
  };
}

async function resolveTrackedAccount(tracked, existingPlayer) {
  const puuid = tracked.puuid || existingPlayer?.puuid || "";
  if (puuid) {
    return riotFetch(`https://${ACCOUNT_REGION}.api.riotgames.com/riot/account/v1/accounts/by-puuid/${enc(puuid)}`);
  }
  return riotFetch(
    `https://${ACCOUNT_REGION}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${enc(tracked.riotName)}/${enc(tracked.tag)}`
  );
}

function existingPlayerSnapshot(existingData, tracked) {
  const players = Array.isArray(existingData.players) ? existingData.players : [];
  const target = normalizePlayerKey(tracked.name);
  const targetRiotId = normalizePlayerKey(`${tracked.riotName}#${tracked.tag}`);
  const fallback = players.find((player) => {
    return (tracked.puuid && player.puuid === tracked.puuid)
      || normalizePlayerKey(player.name) === target
      || normalizePlayerKey(`${player.riotName || ""}#${player.tag || ""}`) === targetRiotId;
  });
  return fallback ? { ...fallback, name: tracked.name, puuid: tracked.puuid || fallback.puuid || "" } : null;
}

function updatedNameHistory(existingPlayer, tracked) {
  const history = Array.isArray(existingPlayer?.nameHistory) ? [...existingPlayer.nameHistory] : [];
  const previous = playerRiotId(existingPlayer);
  const current = playerRiotId(tracked);
  if (previous && current && normalizePlayerKey(previous) !== normalizePlayerKey(current)) {
    const latest = history[history.length - 1];
    if (!latest || normalizePlayerKey(latest.from) !== normalizePlayerKey(previous)
      || normalizePlayerKey(latest.to) !== normalizePlayerKey(current)) {
      history.push({ from: previous, to: current, detectedAt: new Date().toISOString() });
      console.log(`Detected Riot ID change: ${previous} -> ${current}`);
    }
  }
  return history.slice(-20);
}

function refreshExistingMatchIdentity(matchesByKey, player, existingPlayer) {
  const aliases = new Set([
    player.name,
    existingPlayer?.name,
    playerRiotId(player),
    playerRiotId(existingPlayer),
    ...(player.nameHistory || []).flatMap((change) => [change.from, change.to])
  ].filter(Boolean).map(normalizePlayerKey));

  for (const [key, match] of [...matchesByKey.entries()]) {
    const belongsToPlayer = match.playerPuuid === player.puuid
      || aliases.has(normalizePlayerKey(match.player))
      || aliases.has(normalizePlayerKey(match.riotId));
    if (!belongsToPlayer) continue;

    matchesByKey.delete(key);
    const updated = {
      ...match,
      player: player.name,
      playerPuuid: player.puuid,
      riotId: playerRiotId(player)
    };
    matchesByKey.set(matchRowKey(updated), updated);
  }
}

function buildNameChanges(players) {
  return players
    .flatMap((player) => (player.nameHistory || []).map((change) => ({
      player: player.name,
      puuid: player.puuid,
      ...change
    })))
    .sort((a, b) => new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime());
}

function playerRiotId(player) {
  if (!player?.riotName || !player?.tag) return "";
  return `${player.riotName}#${player.tag}`;
}

function normalizePlayerKey(value) {
  return String(value || "")
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase("en-US")
    .replace(/\s+/g, " ");
}

function isRiotNotFound(error) {
  return String(error?.message || "").includes("Riot API error 404");
}

async function buildPlayer(tracked, puuid, nameHistory = []) {
  const player = {
    name: tracked.name,
    riotName: tracked.riotName,
    tag: tracked.tag,
    puuid,
    platformRegion: riotRouting(tracked).platformRegion,
    nameHistory,
    level: 0,
    soloTier: "UNRANKED",
    soloRank: "",
    soloLp: 0,
    soloWins: 0,
    soloLosses: 0,
    soloWr: 0,
    flexTier: "UNRANKED",
    flexRank: "",
    flexLp: 0,
    flexWins: 0,
    flexLosses: 0,
    flexWr: 0,
    notes: "Tracked"
  };

  try {
    const summoner = await riotFetch(
      `https://${riotRouting(player).platformRegion}.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/${enc(puuid)}`
    );
    player.level = Number(summoner.summonerLevel) || 0;
  } catch (error) {
    console.warn(`Summoner lookup failed for ${tracked.name}: ${error.message}`);
  }

  try {
    const entries = await riotFetch(
      `https://${riotRouting(player).platformRegion}.api.riotgames.com/lol/league/v4/entries/by-puuid/${enc(puuid)}`
    );
    applyRank(player, "solo", entries.find((entry) => entry.queueType === "RANKED_SOLO_5x5"));
    applyRank(player, "flex", entries.find((entry) => entry.queueType === "RANKED_FLEX_SR"));
  } catch (error) {
    console.warn(`Rank lookup failed for ${tracked.name}: ${error.message}`);
  }

  player.notes = player.flexTier !== "UNRANKED" ? "Flex tracked" : "Rank data pending";
  await sleep(120);
  return player;
}

function applyRank(player, mode, entry) {
  if (!entry) return;

  player[`${mode}Tier`] = entry.tier || "UNRANKED";
  player[`${mode}Rank`] = entry.rank || "";
  player[`${mode}Lp`] = Number(entry.leaguePoints) || 0;
  player[`${mode}Wins`] = Number(entry.wins) || 0;
  player[`${mode}Losses`] = Number(entry.losses) || 0;
  player[`${mode}Wr`] = winRate(player[`${mode}Wins`], player[`${mode}Losses`]);
}

async function fetchPlayerMatches(player, matchDetailCache, existingMatches) {
  const rows = [];
  const ids = [];

  for (const queueId of RANKED_QUEUES) {
    const matchIds = await riotFetch(
      `https://${riotRouting(player).matchRegion}.api.riotgames.com/lol/match/v5/matches/by-puuid/${enc(player.puuid)}/ids?start=0&count=${MATCH_COUNT_PER_QUEUE}&queue=${queueId}`
    );

    matchIds.forEach((matchId) => ids.push({ matchId, queueId }));
    console.log(`${player.name}: ${matchIds.length} ${queueLabel(queueId)} matches`);
    await sleep(120);
  }

  const uniqueIds = [...new Map(ids.map((item) => [item.matchId, item])).values()];
  const recentIds = new Set([...existingMatches.values()]
    .filter((match) => match.player === player.name)
    .sort((a, b) => new Date(b.gameStart) - new Date(a.gameStart))
    .slice(0, RECENT_MATCH_LIMIT).map((match) => match.matchId));
  const questRefreshes = new Map();

  for (const { matchId, queueId } of uniqueIds) {
    const existing = existingMatches.get(matchRowKey({ matchId, player: player.name }));
    if (existing && !needsStatRefresh(existing) && !(recentIds.has(matchId) && existing.opponentChampion === undefined)) {
      const refreshed = questRefreshes.get(queueId) || 0;
      const needsQuestItem = existing.roleBoundItem === undefined &&
        Date.parse(existing.gameStart) >= ROLE_QUEST_START;
      if (!needsQuestItem || refreshed >= ROLE_QUEST_REFRESH_PER_QUEUE) {
        rows.push(existing);
        continue;
      }
      questRefreshes.set(queueId, refreshed + 1);
    }

    const match = await getMatchDetail(matchId, matchDetailCache);
    const participant = match.info.participants.find((entry) => entry.puuid === player.puuid);
    if (!participant || !RANKED_QUEUES.includes(match.info.queueId)) continue;

    rows.push(toMatchRow(player, match, participant));
    await sleep(120);
  }

  return rows;
}

async function fetchHistoricalMatches(player, matchDetailCache, existingMatches) {
  if (!HISTORICAL_BACKFILL || !HISTORICAL_MATCH_COUNT_PER_QUEUE || !HISTORY_START_YEAR) return [];

  const rows = [];
  const currentYear = new Date().getUTCFullYear();

  for (let year = HISTORY_START_YEAR; year <= currentYear; year += 1) {
    for (const season of seasonWindowsForYear(year)) {
      for (const queueId of RANKED_QUEUES) {
        const existingCount = countExistingMatches(existingMatches, player.name, queueId, season.start, season.end);
        if (existingCount >= HISTORICAL_MATCH_COUNT_PER_QUEUE) {
          await enrichExistingMatchesForWindow(player, matchDetailCache, existingMatches, queueId, season);
          continue;
        }

        const matchIds = await riotFetch(
          `https://${riotRouting(player).matchRegion}.api.riotgames.com/lol/match/v5/matches/by-puuid/${enc(player.puuid)}/ids?start=0&count=${HISTORICAL_MATCH_COUNT_PER_QUEUE}&queue=${queueId}&startTime=${toUnixSeconds(season.start)}&endTime=${toUnixSeconds(season.end)}`
        );

        console.log(
          `${player.name}: ${matchIds.length} historical ${queueLabel(queueId)} matches for ${season.label}`
        );

        for (const matchId of matchIds) {
          const key = matchRowKey({ matchId, player: player.name });
          const existing = existingMatches.get(key);
          if (existing && !needsStatRefresh(existing)) continue;

          const match = await getMatchDetail(matchId, matchDetailCache);
          const participant = match.info.participants.find((entry) => entry.puuid === player.puuid);
          if (!participant || !RANKED_QUEUES.includes(match.info.queueId)) continue;

          const row = toMatchRow(player, match, participant);
          rows.push(row);
          existingMatches.set(matchRowKey(row), row);
          await sleep(120);
        }

        await sleep(120);
      }
    }
  }

  return rows;
}

async function enrichExistingMatchesForWindow(player, matchDetailCache, existingMatches, queueId, season) {
  if (enrichMissingRemaining <= 0) return;

  const rows = [...existingMatches.values()]
    .filter((match) => match.player === player.name && Number(match.queueId) === Number(queueId) && needsStatRefresh(match))
    .filter((match) => {
      const date = new Date(match.gameStart);
      return !Number.isNaN(date.getTime()) && date >= season.start && date < season.end;
    })
    .sort((a, b) => new Date(b.gameStart).getTime() - new Date(a.gameStart).getTime())
    .slice(0, enrichMissingRemaining);

  for (const row of rows) {
    const match = await getMatchDetail(row.matchId, matchDetailCache);
    const participant = match.info.participants.find((entry) => entry.puuid === player.puuid);
    if (!participant || !RANKED_QUEUES.includes(match.info.queueId)) continue;

    const updated = toMatchRow(player, match, participant);
    existingMatches.set(matchRowKey(updated), updated);
    enrichMissingRemaining -= 1;
    await sleep(120);

    if (enrichMissingRemaining <= 0) break;
  }
}

async function getMatchDetail(matchId, cache) {
  if (!cache.has(matchId)) {
    cache.set(
      matchId,
      riotFetch(`https://${matchRegionForId(matchId)}.api.riotgames.com/lol/match/v5/matches/${enc(matchId)}`)
    );
  }

  return cache.get(matchId);
}

function toMatchRow(player, match, part) {
  const durationMin = (Number(match.info.gameDuration) || 0) / 60;
  const team = (match.info.participants || []).filter((entry) => entry.teamId === part.teamId);
  const deaths = Number(part.deaths) || 0;
  const kills = Number(part.kills) || 0;
  const assists = Number(part.assists) || 0;
  const cs = (Number(part.totalMinionsKilled) || 0) + (Number(part.neutralMinionsKilled) || 0);
  const damage = Number(part.totalDamageDealtToChampions) || 0;
  const gold = Number(part.goldEarned) || 0;
  const visionScore = Number(part.visionScore) || 0;
  const teamKills = sumBy(team, "kills");
  const teamDeaths = sumBy(team, "deaths");
  const teamDamage = sumBy(team, "totalDamageDealtToChampions");
  const wardsPlaced = Number(part.wardsPlaced) || 0;
  const wardsKilled = Number(part.wardsKilled) || 0;
  const objectiveDamage = Number(part.damageDealtToObjectives) || 0;

  return {
    matchStatVersion: MATCH_STAT_VERSION,
    matchId: match.metadata.matchId,
    gameStart: new Date(Number(match.info.gameStartTimestamp) || Date.now()).toISOString(),
    gameVersion: match.info.gameVersion || "",
    queueId: Number(match.info.queueId) || 0,
    queueLabel: queueLabel(match.info.queueId),
    durationMin: round(durationMin),
    player: player.name,
    playerPuuid: player.puuid,
    riotId: `${player.riotName}#${player.tag}`,
    champion: part.championName || "Unknown",
    opponentChampion: opponentChampion(match, part),
    role: part.teamPosition || part.lane || "",
    result: part.win ? "Win" : "Loss",
    kills,
    deaths,
    assists,
    kda: round(deaths === 0 ? kills + assists : (kills + assists) / deaths),
    cs,
    csMin: round(durationMin ? cs / durationMin : 0),
    visionScore,
    visionMin: round(durationMin ? visionScore / durationMin : 0),
    damage,
    damageMin: round(durationMin ? damage / durationMin : 0),
    teamKills,
    teamDamage,
    killParticipation: round(teamKills ? ((kills + assists) / teamKills) * 100 : 0),
    damageShare: round(teamDamage ? (damage / teamDamage) * 100 : 0),
    teamDeaths,
    deathShare: round(teamDeaths ? (deaths / teamDeaths) * 100 : 0),
    gold,
    goldMin: round(durationMin ? gold / durationMin : 0),
    wardsPlaced,
    wardsPlacedMin: round(durationMin ? wardsPlaced / durationMin : 0),
    wardsKilled,
    wardsKilledMin: round(durationMin ? wardsKilled / durationMin : 0),
    objectiveDamage,
    objectiveDamageMin: round(durationMin ? objectiveDamage / durationMin : 0),
    items: [part.item0, part.item1, part.item2, part.item3, part.item4, part.item5, part.item6]
      .map((item) => Number(item) || 0),
    roleBoundItem: Number.isInteger(part.roleBoundItem) ? part.roleBoundItem : null,
    summonerSpells: [part.summoner1Id, part.summoner2Id].map((spell) => Number(spell) || 0),
    skinId: part.skinId ?? part.skinID ?? null,
    skinName: part.skinName || "",
    aiNote: makeMatchNote(part, durationMin, cs)
  };
}

function buildSummaryRows(players, matches) {
  return players.map((player) => {
    const recent = matches
      .filter((match) => match.player === player.name)
      .slice(0, RECENT_MATCH_LIMIT);
    const wins = recent.filter((match) => match.result === "Win").length;
    const losses = recent.length - wins;

    return {
      player: player.name,
      games: recent.length,
      wins,
      losses,
      winRate: winRate(wins, losses)
    };
  });
}

function buildLatestNotes(players, matches) {
  return players.map((player) => {
    const recent = matches
      .filter((match) => match.player === player.name)
      .slice(0, RECENT_MATCH_LIMIT);

    if (!recent.length) {
      return {
        date: new Date().toISOString(),
        player: player.name,
        scope: `Last ${RECENT_MATCH_LIMIT} ranked games`,
        summary: `${player.name}: no ranked solo/flex matches imported yet.`,
        strengths: "No match sample yet.",
        weaknesses: "No match data to review.",
        actions: "Run the GitHub Actions data refresh again after this player has ranked matches."
      };
    }

    const wins = recent.filter((match) => match.result === "Win").length;
    const avgKda = average(recent, "kda");
    const avgDeaths = average(recent, "deaths");
    const avgCsMin = average(recent, "csMin");
    const avgVisionMin = average(recent, "visionMin");

    return {
      date: new Date().toISOString(),
      player: player.name,
      scope: `Last ${RECENT_MATCH_LIMIT} ranked games`,
      summary: `${player.name}: last ${recent.length} games, ${wins}W-${recent.length - wins}L, avg KDA ${avgKda.toFixed(2)}, CS/min ${avgCsMin.toFixed(2)}, vision/min ${avgVisionMin.toFixed(2)}.`,
      strengths: avgKda >= 3 ? "Good fight conversion and survival." : "Some useful moments, but consistency is not there yet.",
      weaknesses: avgDeaths >= 6 ? "Death count is too high." : "Main issue is likely macro timing, not pure mechanics.",
      actions: "Review deaths before objectives, recall earlier, and track whether CS/min drops after 14 minutes."
    };
  });
}

async function loadExistingData() {
  if (process.env.BASELINE_DATA_PATH) {
    const data = JSON.parse(await readFile(process.env.BASELINE_DATA_PATH, "utf8"));
    console.log(`Loaded ${data.matches.length} matches from durable snapshot storage`);
    return data;
  }
  try {
    const response = await fetch(EXISTING_DATA_URL, {
      headers: {
        Accept: "application/json",
        "User-Agent": "RiftLabDataUpdater"
      }
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    console.log(`Loaded ${Array.isArray(data.matches) ? data.matches.length : 0} existing deployed matches`);
    return data;
  } catch (remoteError) {
    if (process.env.GITHUB_ACTIONS === "true") {
      throw new Error(`Could not load deployed baseline data: ${remoteError.message}`);
    }

    try {
      const text = await readFile(OUTPUT_PATH, "utf8");
      const data = JSON.parse(text);
      console.warn(`Using local existing data after remote load failed: ${remoteError.message}`);
      return data;
    } catch {
      console.warn(`No existing data loaded: ${remoteError.message}`);
      return { matches: [] };
    }
  }
}

function mergeMatches(matchesByKey, rows) {
  rows.forEach((row) => {
    const key = matchRowKey(row);
    if (key) matchesByKey.set(key, row);
  });
}

function matchRowKey(match) {
  if (!match || !match.matchId || !match.player) return "";
  return `${match.matchId}|${match.player}`;
}

function seasonWindowsForYear(year) {
  if (year === 2026) {
    return [
      {
        label: "2026 Season 1",
        start: new Date(Date.UTC(2026, 0, 8, 5)),
        end: new Date(Date.UTC(2026, 3, 29, 5))
      },
      {
        label: "2026 Season 2",
        start: new Date(Date.UTC(2026, 3, 29, 5)),
        end: new Date(Date.UTC(2026, 6, 29, 5))
      },
      {
        label: "2026 Season 3",
        start: new Date(Date.UTC(2026, 6, 29, 5)),
        end: new Date(Date.UTC(2027, 0, 6, 17))
      }
    ];
  }

  return [
    {
      label: `${year} Season 1`,
      start: year === 2027 ? new Date(Date.UTC(2027, 0, 6, 17)) : new Date(Date.UTC(year, 0, 1)),
      end: new Date(Date.UTC(year, 4, 1))
    },
    {
      label: `${year} Season 2`,
      start: new Date(Date.UTC(year, 4, 1)),
      end: new Date(Date.UTC(year, 8, 1))
    },
    {
      label: `${year} Season 3`,
      start: new Date(Date.UTC(year, 8, 1)),
      end: new Date(Date.UTC(year + 1, 0, 1))
    }
  ];
}

function countExistingMatches(matchesByKey, playerName, queueId, start, end) {
  let count = 0;
  for (const match of matchesByKey.values()) {
    if (match.player !== playerName || Number(match.queueId) !== Number(queueId)) continue;
    const date = new Date(match.gameStart);
    if (!Number.isNaN(date.getTime()) && date >= start && date < end) count += 1;
  }
  return count;
}

function needsStatRefresh(match) {
  return Number(match?.matchStatVersion) < MATCH_STAT_VERSION ||
    match?.killParticipation === undefined ||
    match?.damageShare === undefined ||
    match?.wardsPlacedMin === undefined ||
    match?.objectiveDamageMin === undefined;
}

function toUnixSeconds(date) {
  return Math.floor(date.getTime() / 1000);
}

function makeMatchNote(part, durationMin, cs) {
  const deaths = Number(part.deaths) || 0;
  const kills = Number(part.kills) || 0;
  const assists = Number(part.assists) || 0;
  const kda = deaths === 0 ? kills + assists : (kills + assists) / deaths;
  const cspm = durationMin ? cs / durationMin : 0;
  const visionpm = durationMin ? (Number(part.visionScore) || 0) / durationMin : 0;

  if (part.win && kda >= 4) return "Clean win. Keep this pattern: controlled deaths, useful fights, no circus required.";
  if (deaths >= 8) return "Too many deaths. Review the first 3 avoidable deaths.";
  if (cspm < 5 && durationMin > 15) return "CS is low. Fix wave collection before hunting highlight plays.";
  if (visionpm < 0.6 && durationMin > 15) return "Vision contribution is weak. Buy control wards and prepare objectives earlier.";
  if (!part.win && kda >= 3) return "Good individual game but not converted. Check objective setup and side-lane timing.";
  return "Average game. Look for one repeated mistake, not ten excuses.";
}

async function riotFetch(url, attempt = 1) {
  await paceRiotRequest();

  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "X-Riot-Token": RIOT_API_KEY
    }
  });

  if (response.ok) return response.json();

  const body = await response.text();
  const retryable = response.status === 429 || response.status >= 500;
  if (retryable && attempt < 4) {
    const retryAfter = Number(response.headers.get("retry-after"));
    const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * attempt;
    console.warn(`Riot API ${response.status}; retrying in ${delay}ms`);
    await sleep(delay);
    return riotFetch(url, attempt + 1);
  }

  throw new Error(`Riot API error ${response.status}: ${body.slice(0, 500)}`);
}

async function paceRiotRequest() {
  const now = Date.now();
  const waitMs = nextRiotRequestAt - now;
  if (waitMs > 0) await sleep(waitMs);
  nextRiotRequestAt = Date.now() + RIOT_REQUEST_DELAY_MS;
}

async function loadSampleData() {
  const text = await readFile(SAMPLE_DATA_PATH, "utf8");
  return JSON.parse(text);
}

async function writeJson(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function bestRecentText(summaryRows) {
  const best = [...summaryRows].sort((a, b) => b.winRate - a.winRate)[0];
  return best ? `${best.player} ${Math.round(best.winRate)}%` : "No games";
}

function highestRankText(players, mode) {
  const best = [...players].sort((a, b) => rankScore(b, mode) - rankScore(a, mode))[0];
  if (!best) return "No rank";
  return `${best.name} ${rankText(best[`${mode}Tier`], best[`${mode}Rank`], best[`${mode}Lp`])}`;
}

function worstSoloText(players) {
  const ranked = players.filter((player) => player.soloWins + player.soloLosses > 0);
  const worst = ranked.sort((a, b) => a.soloWr - b.soloWr)[0];
  return worst ? `${worst.name} ${Math.round(worst.soloWr)}%` : "No solo games";
}

function rankScore(player, mode) {
  const tierMap = {
    IRON: 1,
    BRONZE: 2,
    SILVER: 3,
    GOLD: 4,
    PLATINUM: 5,
    EMERALD: 6,
    DIAMOND: 7,
    MASTER: 8,
    GRANDMASTER: 9,
    CHALLENGER: 10
  };
  const divisionMap = { IV: 1, III: 2, II: 3, I: 4 };
  return (tierMap[String(player[`${mode}Tier`]).toUpperCase()] || 0) * 10000 +
    (divisionMap[String(player[`${mode}Rank`]).toUpperCase()] || 0) * 1000 +
    (Number(player[`${mode}Lp`]) || 0);
}

function rankText(tier, rank, lp) {
  if (!tier || tier === "UNRANKED") return "Unranked";
  return `${titleCase(tier)}${rank ? ` ${rank}` : ""}${Number(lp) ? ` ${lp} LP` : ""}`;
}

function queueLabel(queueId) {
  if (Number(queueId) === 420) return "Ranked Solo/Duo";
  if (Number(queueId) === 440) return "Ranked Flex";
  return "Other";
}

function average(rows, key) {
  if (!rows.length) return 0;
  return rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0) / rows.length;
}

function sumBy(rows, key) {
  return rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0);
}

function winRate(wins, losses) {
  const total = Number(wins) + Number(losses);
  return total ? round((Number(wins) / total) * 100) : 0;
}

function round(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function titleCase(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function enc(value) {
  return encodeURIComponent(String(value).trim());
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
