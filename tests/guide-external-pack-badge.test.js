'use strict';
// Subtle Community / Imported source badge on the guide window, Play Next card,
// and Guide End window for non-official guides (official Polestar and internal
// guides show no badge).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const FILES = ['Core/Core.xml', 'Theme/Theme.xml', 'UI/UI.xml'];

function run(script) {
	return runAddon({
		stubs: ['stub_ui.lua'],
		addons: [{ name: 'Polestar', files: FILES }],
		script: `uistub.install()\nPolestar.Guides.Pack = uistub.realGuides.Pack\nPolestar.Guides.OWN_EXTRA = uistub.realGuides.OWN_EXTRA\nstub.login()\nlocal GF = Polestar.UI.GuideFrame\nlocal UI = Polestar.UI\nlocal function addGuide(g)\n\tassert(Polestar.RegisterGuide(g))\n\tuistub.guides[g.id] = g\nend\n${script}`,
	}).emitted;
}

test('GuideFrame hides PackTag on official Polestar guides and shows subtle chip for community packs and imported guides', () => {
	const [out] = run(`
		assert(Polestar.RegisterPack({
			id = "community-desolace",
			format = 12,
			addon = "Community_Desolace",
			title = "Desolace Route Pack",
			author = "BeemerFriend",
			version = "1.0.0",
			license = "MIT",
		}))
		assert(Polestar.RegisterPack({ id = "lookup", internal = true, title = "Lookup" }))
		addGuide({
			id = "community-desolace/desolace-40-41",
			pack = "community-desolace",
			title = "Desolace",
			minLevel = 40,
			maxLevel = 41,
			steps = { { title = "Step 1", goals = { { t = "task", text = "Do thing", status = "active" } } } },
		})
		addGuide({
			id = "custom/desolace-40-41",
			pack = "imported",
			title = "Desolace",
			minLevel = 40,
			maxLevel = 41,
			steps = { { title = "Step 1", goals = { { t = "task", text = "Do thing", status = "active" } } } },
		})
		addGuide({
			id = "lookup/test",
			pack = "lookup",
			title = "Lookup Test",
			steps = { { title = "Step 1", goals = { { t = "task", text = "Do thing", status = "active" } } } },
		})

		-- Official Polestar guide
		uistub.setGuide(uistub.elwynn, 1)
		GF.Render(); GF.Layout()
		local officialShown = GF.packBar:IsShown()

		-- Internal lookup guide
		uistub.setGuide("lookup/test", 1)
		GF.Render(); GF.Layout()
		local internalShown = GF.packBar:IsShown()

		-- Community pack guide
		uistub.setGuide("community-desolace/desolace-40-41", 1)
		GF.Render(); GF.Layout()
		local commShown = GF.packBar:IsShown()
		local commChip = GF.packBar.Chip.Text:GetText()
		local commText = GF.packBar.Text:GetText()
		local commExt = UI.ExternalPack(Polestar.Guides.Get("community-desolace/desolace-40-41"))

		-- Imported guide
		uistub.setGuide("custom/desolace-40-41", 1)
		GF.Render(); GF.Layout()
		local impShown = GF.packBar:IsShown()
		local impChip = GF.packBar.Chip.Text:GetText()
		local impText = GF.packBar.Text:GetText()
		local impExt = UI.ExternalPack(Polestar.Guides.Get("custom/desolace-40-41"))

		emit({
			officialShown = officialShown,
			internalShown = internalShown,
			commShown = commShown,
			commChip = commChip,
			commText = commText,
			commLine = commExt and commExt.line or false,
			commAuthor = commExt and commExt.author or false,
			impShown = impShown,
			impChip = impChip,
			impText = impText,
			impLine = impExt and impExt.line or false,
			errors = #Polestar.Errors(),
		})
	`);

	assert.equal(out.officialShown, false, 'official Polestar guide has no packBar');
	assert.equal(out.internalShown, false, 'internal lookup guide has no packBar');
	assert.equal(out.commShown, true, 'community pack guide shows packBar');
	assert.equal(out.commChip, 'Community');
	assert.equal(out.commText, 'Desolace Route Pack');
	assert.equal(out.commLine, 'Community pack: Desolace Route Pack');
	assert.equal(out.commAuthor, 'BeemerFriend');
	assert.equal(out.impShown, true, 'imported guide shows packBar');
	assert.equal(out.impChip, 'Imported');
	assert.equal(out.impText, 'Not an official Polestar route');
	assert.equal(out.impLine, 'Imported guide');
	assert.equal(out.errors, 0);
});

test('GuideEnd and PlayNext surface the external source on community and imported guides, never on official guides', () => {
	const [out] = run(`
		assert(Polestar.RegisterPack({
			id = "comm-next",
			format = 12,
			addon = "Community_Next",
			title = "Wanderer Routes",
			author = "Scout",
			version = "1.0.0",
			license = "MIT",
		}))
		addGuide({
			id = "comm-next/part-1",
			pack = "comm-next",
			title = "Desolace",
			minLevel = 40, maxLevel = 41,
			next = "comm-next/part-2",
			steps = { { title = "Done", goals = { { t = "task", text = "Finish", status = "done" } } } },
		})
		addGuide({
			id = "comm-next/part-2",
			pack = "comm-next",
			title = "Feralas",
			minLevel = 41, maxLevel = 43,
			steps = { { title = "Start", goals = { { t = "task", text = "Begin", status = "active" } } } },
		})
		addGuide({
			id = "custom/part-2",
			pack = "imported",
			title = "Tanaris",
			minLevel = 43, maxLevel = 45,
			steps = { { title = "Start", goals = { { t = "task", text = "Begin", status = "active" } } } },
		})

		local GE = Polestar.UI.GuideEnd
		uistub.setGuide("comm-next/part-1", 1)
		GE.Show({ guideId = "comm-next/part-1", next = "comm-next/part-2" })
		local endText = GE.frame.Text:GetText()
		GE.Hide()

		GF.PlayNext.Paint(Polestar.Guides.Get("comm-next/part-2"), "comm-next/part-1")
		local commEyebrow = GF.PlayNext.card().Eyebrow:GetText()

		GF.PlayNext.Paint(Polestar.Guides.Get("custom/part-2"), "comm-next/part-1")
		local impEyebrow = GF.PlayNext.card().Eyebrow:GetText()

		GF.PlayNext.Paint(Polestar.Guides.Get(uistub.elwynn), uistub.elwynn)
		local offEyebrow = GF.PlayNext.card().Eyebrow:GetText()

		emit({
			endText = endText,
			commEyebrow = commEyebrow,
			impEyebrow = impEyebrow,
			offEyebrow = offEyebrow,
			errors = #Polestar.Errors(),
		})
	`);

	assert.match(out.endText, /Community pack: Wanderer Routes/);
	assert.equal(out.commEyebrow, 'PLAY NEXT · WANDERER ROUTES');
	assert.equal(out.impEyebrow, 'PLAY NEXT · IMPORTED');
	assert.equal(out.offEyebrow, 'PLAY NEXT');
	assert.equal(out.errors, 0);
});
