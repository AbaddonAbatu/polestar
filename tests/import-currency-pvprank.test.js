'use strict';
// Format-14 import strings must retain the currency and current PvP-rank
// fields that the addon reader validates.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

function adler32(value) {
	let a = 1;
	let b = 0;
	for (const byte of Buffer.from(value)) {
		a = (a + byte) % 65521;
		b = (b + a) % 65521;
	}
	return (((b << 16) | a) >>> 0).toString(16).padStart(8, '0');
}

test('format-14 import strings preserve currency and PvP-rank goals', () => {
	const payload = JSON.stringify({
		format: 14,
		license: 'CC0-1.0',
		guide: {
			id: 'ashergarland/pvp-import-test',
			title: 'PvP import test',
			steps: [{
				title: 'Track progression',
				goals: [
					{ t: 'currency', currency: 1792, amount: 7000, currencyName: 'Honor Points', forItem: 123 },
					{ t: 'pvprank', pvpRank: 4 },
				],
			}],
		},
	});
	const chunks = [];
	const bytes = Array.from(Buffer.from(payload), (byte) => byte);
	for (let i = 0; i < bytes.length; i += 48) {
		chunks.push(`string.char(${bytes.slice(i, i + 48).join(',')})`);
	}
	const { emitted } = runAddon({
		stubs: ['stub_world.lua'],
		addons: [{ name: 'Polestar', files: ['Core/Core.xml'] }],
		before: `local payload = ${chunks.join(' .. ')}
			C_EncodingUtil = {
				DecodeBase64 = function() return payload end,
				DecompressString = function(value) return value end,
			}`,
		script: `local entry, reason = Polestar.Import.Decode("!PS1!${adler32(payload)}!AAAA")
			local goals = entry and entry.guide.steps[1].goals
			emit({
				ok = entry ~= nil, reason = reason, format = entry and entry.format,
				currency = goals and goals[1], rank = goals and goals[2],
			})`,
	});
	const [result] = emitted;
	assert.equal(result.ok, true, result.reason);
	assert.equal(result.format, 14);
	assert.deepEqual(result.currency, {
		t: 'currency', currency: 1792, amount: 7000, currencyName: 'Honor Points', forItem: 123,
	});
	assert.deepEqual(result.rank, { t: 'pvprank', pvpRank: 4 });
});
