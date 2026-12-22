"""Append-only public topic research projections (not calculation authority)."""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0053_v20_topic_research"
down_revision = "0052_company_research_publications"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "company_research_publications",
        sa.Column("effective_date", sa.Date, nullable=True),
        schema="topicpilot",
    )
    op.create_table(
        "topic_research_publications",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "topic_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("topicpilot.topics.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("effective_date", sa.Date, nullable=False),
        sa.Column("source_projection_sha256", sa.String(64), nullable=False),
        sa.Column("public_payload_sha256", sa.String(64), nullable=False),
        sa.Column("public_payload", postgresql.JSONB, nullable=False),
        sa.Column("published_by", sa.String(128), nullable=False),
        sa.Column(
            "published_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.UniqueConstraint("topic_id", "effective_date", name="uq_topic_research_effective"),
        sa.UniqueConstraint(
            "topic_id", "source_projection_sha256", name="uq_topic_research_source"
        ),
        sa.CheckConstraint(
            "source_projection_sha256 ~ '^[0-9a-f]{64}$' AND public_payload_sha256 ~ '^[0-9a-f]{64}$'",
            name="ck_topic_research_hashes",
        ),
        sa.CheckConstraint(
            "jsonb_typeof(public_payload) = 'object' AND public_payload ->> 'topicId' = topic_id::text AND public_payload ->> 'publicationStatus' = 'PUBLISHED'",
            name="ck_topic_research_public_payload",
        ),
        schema="topicpilot",
    )
    op.execute("""CREATE TRIGGER trg_topic_research_publications_append_only BEFORE UPDATE OR DELETE
      ON topicpilot.topic_research_publications FOR EACH ROW
      EXECUTE FUNCTION topicpilot.reject_stock_add_journal_mutation()""")


def downgrade():
    raise RuntimeError("Topic research publication history is append-only; use versioned rollback.")
