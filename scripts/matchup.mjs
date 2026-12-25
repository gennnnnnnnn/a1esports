export function opponentChampion(match, participant) {
  const positions = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
  const positionOf = (entry) => positions.includes(entry.teamPosition) ? entry.teamPosition : entry.individualPosition;
  const position = positionOf(participant);
  if (!positions.includes(position)) return "";
  const opponents = (match.info?.participants || []).filter((entry) => entry.teamId !== participant.teamId && positionOf(entry) === position);
  return opponents.length === 1 ? opponents[0].championName || "" : "";
}
