-- Rebuildable score order, in bounded blocks. The first block also tracks
-- whether the public membership has changed since ranking.
CREATE TABLE catalog_rank_snapshots (
  generation INTEGER NOT NULL,
  part INTEGER NOT NULL,
  items TEXT NOT NULL CHECK (json_valid(items)),
  changed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (generation, part)
) STRICT;

CREATE TRIGGER catalog_rank_insert AFTER INSERT ON projects
WHEN NEW.visibility = 'public' AND NEW.published_version_id IS NOT NULL AND NEW.deleted_at IS NULL
BEGIN
  UPDATE catalog_rank_snapshots SET changed = 1 WHERE generation = (SELECT MAX(generation) FROM catalog_rank_snapshots)
    AND part = 0 AND changed = 0;
END;

CREATE TRIGGER catalog_rank_delete AFTER DELETE ON projects
WHEN OLD.visibility = 'public' AND OLD.published_version_id IS NOT NULL AND OLD.deleted_at IS NULL
BEGIN
  UPDATE catalog_rank_snapshots SET changed = 1 WHERE generation = (SELECT MAX(generation) FROM catalog_rank_snapshots)
    AND part = 0 AND changed = 0;
END;

CREATE TRIGGER catalog_rank_update AFTER UPDATE OF visibility, published_version_id, deleted_at ON projects
WHEN (NEW.visibility = 'public' AND NEW.published_version_id IS NOT NULL AND NEW.deleted_at IS NULL)
  <> (OLD.visibility = 'public' AND OLD.published_version_id IS NOT NULL AND OLD.deleted_at IS NULL)
BEGIN
  UPDATE catalog_rank_snapshots SET changed = 1 WHERE generation = (SELECT MAX(generation) FROM catalog_rank_snapshots)
    AND part = 0 AND changed = 0;
END;
