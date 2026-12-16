'use strict';
// #5587: the route moves on once a step's required goals are done, even with its optional goals still open. Optional
// work of a quest in the log is said as the route passes it (the "Skipped" notice, STEP_SKIPPED), never silently:
// "Skipped “Kobold Camp Cleanup”  ·  Optional, still open: Kobold Vermin". Optional work of no quest, or of a quest
// the player never took, passes quietly. Real Engine against the stub world (tests/helpers/play-guide.js).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { playGuide } = require('./helpers/play-guide');

function pass(lines) {
	const out = playGuide(lines, `w.accept(7, { { text = "Kobold Vermin slain", required = 10 } })
		stub.fire("QUEST_LOG_UPDATE")
		local said = {}
		Polestar.On("STEP_SKIPPED", function(_, _, skips)
			for _, k in ipairs(skips) do said[#said + 1] = (k.title or "") .. " | " .. (k.text or "") end
		end)
		snap()
		E.ToggleGoal(1, 2)
		snap()
		emit({ said = said })`);
	return { before: out[0].live, after: out[1].live, said: Object.values(out[2].said || {}) };
}

test('the route passing open optional work of a quest in the log says so (#5587)', () => {
	const out = pass(['step Marshal', '  accept 7', '  task "Talk to the guards"', '  kill 6 quest 7 optional', 'step Back', '  turnin 7']);
	assert.equal(out.before, 1, 'the route starts on the step with the optional kills');
	assert.equal(out.after, 2, 'and moves on with them still open');
	assert.deepEqual(out.said, ['Kobold Camp Cleanup | Optional, still open: Kobold Vermin']);
});

test('optional work of no quest passes quietly', () => {
	const out = pass(['step Marshal', '  accept 7', '  task "Talk to the guards"', '  kill 6 optional', 'step Back', '  turnin 7']);
	assert.equal(out.after, 2);
	assert.deepEqual(out.said, []);
});

test('optional work a later step comes back for passes quietly', () => {
	const out = pass(['step Marshal', '  accept 7', '  task "Talk to the guards"', '  kill 6 quest 7 optional', 'step Back', '  kill 6 quest 7', '  turnin 7']);
	assert.equal(out.after, 2);
	assert.deepEqual(out.said, []);
});
