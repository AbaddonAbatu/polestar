---
section: players
---
- Performance: zooming the world map with area outlines on screen costs
  much less. When only the outline width needs to change, each area keeps
  its worked-out shape and recomputes just the edge; an unchanged area is
  not drawn again. What you see is unchanged.
