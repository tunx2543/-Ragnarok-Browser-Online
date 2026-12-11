# Monster spawn data and placement

## Safe zones
The following configured towns are safe zones and never receive automatic or GM-requested monster spawns:
- prontera
- izlude
- geffen
- payon
- morocc

Unknown maps also receive no generic fallback monsters. A map must have an explicit spawn list.

## GAT-based placement
After a player loads a map from the original GRF, the browser packs the map's GAT walkability cells into a bitset and sends it to the game server. The server:
1. accepts navigation data only for the authenticated character's current map;
2. validates dimensions and payload size;
3. chooses initial monster coordinates only from walkable cells inside the map's configured spawn area;
4. keeps monster wandering targets on walkable GAT cells;
5. returns monsters to their original spawn cell after the configured respawn delay.

The navigation bitset currently comes from the authenticated client. The server owns the spawn rules and chooses coordinates, but independent server-side GRF/GAT verification is still a follow-up hardening task. General player movement collision is also separate work.

## Prontera Field 08 (Pre-Renewal)
The initial population is based on the Pre-Renewal rAthena field spawn script:
- Lunatic (ID 1063): 40
- Pupa (ID 1008): 20
- Poring (ID 1002): 70
- Drops (ID 1113): 10

The rAthena script uses `prt_fild08,0,0` for map-wide random placement. This project interprets that as the full GAT grid, then filters candidate cells through walkability. Respawn delay is configured here as 5 seconds.

Source:
- https://github.com/rathena/rathena/blob/master/npc/pre-re/mobs/fields/prontera.txt
- https://github.com/rathena/rathena/blob/master/db/pre-re/mob_db.yml

rAthena source data is distributed under the GNU General Public License (GPL); review its license terms before redistributing derived data or binaries.
