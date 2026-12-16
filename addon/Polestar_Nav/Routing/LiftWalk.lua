-- Only the last few turns of a walk onto a lift, and the first few off
-- it, need the small cells. tools/lib/nav/lift-walks.js checks both ways
-- along the ramp and stores a turn toward the landing in each cell.
local _, ns = ...
local Grid = ns.PathGrid
local abs, floor, ceil, sqrt = math.abs, math.floor, math.ceil, math.sqrt
local SIZE, HALF, ROOT, CELL = 55, 27, 1512, 25 / 12
local COUNT = SIZE * SIZE

-- Zero means no connection. The high four bits of the turn word narrow
-- the height tolerance where a second floor lies close under the ramp.
local function read(data, k)
	if k <= 0 or k >= COUNT then return end
	local i = 5 * k + 1
	local a, b, c, d, mask = data:byte(i, i + 4)
	local word = c + 256 * d
	local turn, guard = word % 4096, floor(word / 4096)
	if turn <= 0 or turn >= COUNT then return end
	return (a + 256 * b - 32768) / 64, turn, guard == 0 and 1.59 or (guard - 1) / 10 + .01, mask
end

local function centre(g, k)
	return (g.north + floor(k / SIZE) + .5) * CELL, (g.west + k % SIZE + .5) * CELL
end

local function locate(g, x, y, z)
	if not z then return end
	-- The south and east cell owns a boundary in the source grid.
	local i = ceil(x * 12 / 25) - 1 - g.north
	local j = ceil(y * 12 / 25) - 1 - g.west
	if i < 0 or i >= SIZE or j < 0 or j >= SIZE then return end
	local k = i * SIZE + j
	local h, _, guard = read(g.data, k)
	if h and abs(h - z) <= guard then return k end
end

-- Neighbour bits run clockwise from east. They describe the original
-- approach to the ramp. The turns themselves were checked independently
-- against all layers and can pass above or below the one in this mask.
local bits = { [-1]=1, [-SIZE-1]=2, [-SIZE]=4, [-SIZE+1]=8, [1]=16, [SIZE+1]=32, [SIZE]=64, [SIZE-1]=128 }
local function linked(g, k, q)
	local bit = bits[q - k]
	if not bit then return false end
	local _, _, _, a = read(g.data, k)
	local _, _, _, b = read(g.data, q)
	return a and b and floor(a / bit) % 2 == 1 and floor(b / bits[k - q]) % 2 == 1
end

-- Rounding either coordinate to tenths must still put the player on
-- this floor and within one checked step of the same starting cell.
local function anchor(g, p)
	local k = locate(g, p.x, p.y, p.z)
	if not k then return end
	for dx = -1, 1 do
		for dy = -1, 1 do
			local q = locate(g, p.x + dx * .051, p.y + dy * .051, p.z)
			if not q or (q ~= k and not linked(g, k, q)) then return end
		end
	end
	return k
end

-- Walk the existing segment in the order it crosses the cell boundaries.
local function clear(g, p, q)
	local a, b = locate(g, p.x, p.y, p.z), locate(g, q.x, q.y, q.z)
	if not a or not b then return false end
	local sx, sy = q.x > p.x and 1 or -1, q.y > p.y and 1 or -1
	local dx, dy = abs(q.x - p.x), abs(q.y - p.y)
	for _ = 1, SIZE * 2 do
		if a == b then return true end
		local x, y = centre(g, a)
		local d = (sx * (x - p.x) + .5 * CELL) * dy - (sy * (y - p.y) + .5 * CELL) * dx
		local step
		if floor(a / SIZE) == floor(b / SIZE) then step = sy
		elseif a % SIZE == b % SIZE then step = sx * SIZE
		elseif abs(d) < 1e-8 then step = sx * SIZE + sy
		else step = d < 0 and sx * SIZE or sy end
		if not linked(g, a, a + step) then return false end
		a = a + step
	end
	return false
end

local function distance2(a, b)
	return (a.x - b.x)^2 + (a.y - b.y)^2
end

-- Intersect the actual walk with a circle around the landing. The
-- inner endpoint must be inside the circle and the outer one outside.
local function split(a, b, r, c)
	local x, y = b.x - a.x, b.y - a.y
	local d = x*x + y*y
	local h = distance2(a, c) - r*r
	if d == 0 or h >= 0 or distance2(b, c) <= r*r then return end
	local m = x * (a.x - c.x) + y * (a.y - c.y)
	local t = (-m + sqrt(m*m - d*h)) / d
	return { map = a.map, x = a.x + x*t, y = a.y + y*t, z = a.z + (b.z - a.z)*t }
end

local function join(g, line, i, dir)
	local j, c = i, g.landing
	while true do
		local b = line[j + dir]
		if not b or not b.z or line[math.max(j, j + dir)].rideFrom or b.detail
			or abs(b.z - c.z) > 26 or distance2(b, c) > 52^2 then break end
		j = j + dir
	end
	local a = line[j]
	-- A long last leg may have no vertex on the ramp. Bind on that
	-- same leg. Never skip a failed step to use a closer point.
	if j ~= i and not anchor(g, a) and distance2(a, c) > 40^2 then
		local p = split(line[j - dir], a, 40, c)
		if p and anchor(g, p) and clear(g, a, p) then return j, p end
	end
	local outer = line[j + dir]
	if (j == i or not anchor(g, a)) and a.z and abs(a.z - c.z) <= 1.6
		and outer and outer.z and abs(outer.z - c.z) <= 26 and distance2(outer, c) > 52^2
		and not line[math.max(j, j + dir)].rideFrom and not outer.detail then
		local p = split(a, outer, 40, c)
		if p and anchor(g, p) and (j == i or distance2(a, c) > 10^2) then return j + dir, p end
		local q = split(a, outer, 20, c)
		if p and q and anchor(g, q) and clear(g, p, q) then return j + dir, q end
	end
	-- Take the outermost verified join. Nearer the deck the old line
	-- can already be past the first turn or below the ramp.
	while j ~= i do
		if anchor(g, line[j]) then return j, line[j] end
		if j - dir == i or not clear(g, line[j], line[j - dir]) then return end
		j = j - dir
	end
end

local function approach(st, points, i, dir, e, key)
	local data = Grid.unpackField(st.D, "liftWalk", key)
	if not data or #data ~= COUNT * 5 then return end
	local g = { data = data, north = floor(e.wx * 12 / 25) - HALF, west = floor(e.wy * 12 / 25) - HALF }
	local x, y = centre(g, ROOT)
	local h = read(data, ROOT)
	if not h or abs(h - e.z) > .06 or abs(x - e.wx) > .051 or abs(y - e.wy) > .051 then return end
	g.landing = { x = x, y = y, z = h }
	if not points[i].z or abs(points[i].z - h) > 1.6 or distance2(g.landing, points[i]) > 6^2 then return end
	local j, p = join(g, points, i, dir)
	if not j then return end
	local k = anchor(g, p)
	local path, yards = {}, 0
	local function add(X, Y, Z)
		local pt = { map = st.map, x = X, y = Y, z = Z, detail = true, covered = true }
		if path[1] then
			local d = sqrt(distance2(path[#path], pt))
			if d < 1e-7 then return end
			yards = yards + d
		end
		path[#path + 1] = pt
	end
	add(p.x, p.y, p.z)
	for _ = 1, 64 do
		local z, turn = read(data, k)
		if not z then return end
		local X, Y = centre(g, k)
		add(X, Y, z)
		if k == ROOT then
			if turn ~= ROOT then return end
			add(e.wx, e.wy, e.z)
			if yards > 2.6 * sqrt(distance2(p, g.landing)) + 5 then return end
			return path, j, p ~= points[j]
		end
		k = turn
	end
end

local function onDeck(p, landing)
	return p.z and math.abs(p.z - landing.z) <= 1.6
		and (p.x - landing.wx)^2 + (p.y - landing.wy)^2 <= 3^2
end

-- Splice only a pair of connected walks around an existing ride. Keep
-- the two landings adjacent so the shaft can never become a walking leg.
function Grid.liftLine(st, points)
	local list = PolestarNavChokepoints and PolestarNavChokepoints[st.map]
	if not (list and st.D.packed and st.D.packed.liftWalk) then return end
	local out, cursor, missed = nil, 1
	for i = 2, #points do
		local a, b = points[i-1], points[i]
		local e = b.boarding
		local f = e and list[e.pair]
		-- A missing walk at a terminal already on the deck needs no
		-- approach. Trying another lift would take the player off it.
		if f and list[f.pair] == e and b.rideFrom == a and i > 2 and i < #points
			and not onDeck(points[1], e) and not onDeck(points[#points], f) then
			local before, left, splitStart = approach(st, points, i-1, -1, e, f.pair)
			local after, right, splitEnd = approach(st, points, i, 1, f, e.pair)
			if not before or not after then
				missed = missed or e
			-- Never replace a neighbouring ride's landing. Its adjacent
			-- point must still name that same table as its departure.
			elseif left >= cursor and (splitStart or not points[left].rideFrom)
				and (splitEnd or not points[right+1] or not points[right+1].rideFrom) then
				out = out or { wet = points.wet }
				for j = cursor, left - (splitStart and 0 or 1) do out[#out + 1] = points[j] end
				for _, p in ipairs(before) do out[#out + 1] = p end
				after[#after].rideFrom, after[#after].boarding = out[#out], e
				for j = #after, 1, -1 do out[#out + 1] = after[j] end
				cursor = right + (splitEnd and 0 or 1)
			end
		end
		Grid.tick()
	end
	if out then for i = cursor, #points do out[#out + 1] = points[i] end end
	return out, missed
end
