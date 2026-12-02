package org.javacam;

import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;

@Mapper
interface ReadingHistoryMapper {
    record Item(String jobId, String paperId, String title, String status, Instant openedAt, String description) {}

    String VISIBLE = """
        FROM library_job j
        LEFT JOIN reading_history_card c ON c.job_id=j.id AND c.username=#{username}
        LEFT JOIN reading_history h ON h.job_id=j.id AND h.username=#{username}
        LEFT JOIN (
            SELECT job_id, MAX(updated_at) AS saved_at FROM reading_record
            WHERE username=#{username} GROUP BY job_id
        ) r ON r.job_id=j.id
        LEFT JOIN catalog_paper p ON p.id=j.paper_id COLLATE utf8mb4_bin AND p.active
        WHERE (j.owner_key=CONCAT('user:',#{username})
           OR (j.owner_key IS NULL AND p.id IS NOT NULL
               AND (c.opened_at IS NOT NULL OR h.job_id IS NOT NULL OR r.job_id IS NOT NULL)))
          AND COALESCE(c.hidden,FALSE)=FALSE
        """;

    @Select("""
        SELECT j.id, NULLIF(j.paper_id,''), COALESCE(c.title,p.title,j.filename), j.status,
               COALESCE(c.opened_at,h.opened_at,r.saved_at,j.updated_at) AS opened_at, COALESCE(c.description,'')
        """ + VISIBLE + """
        ORDER BY opened_at DESC,j.id
        LIMIT 24
        """)
    List<Item> list(String username);

    @Insert("""
        INSERT INTO reading_history_card(username,job_id,opened_at)
        SELECT #{username},j.id,CURRENT_TIMESTAMP(6) FROM library_job j
        WHERE j.id=#{job}
          AND (j.owner_key=CONCAT('user:',#{username}) OR (
              j.owner_key IS NULL AND EXISTS (
                  SELECT 1 FROM catalog_paper p WHERE p.id=j.paper_id COLLATE utf8mb4_bin AND p.active
              )
          ))
        ON DUPLICATE KEY UPDATE opened_at=CURRENT_TIMESTAMP(6),hidden=FALSE
        """)
    int recordOpen(String username, String job);

    @Insert("""
        INSERT INTO reading_history_card(username,job_id,title,description)
        SELECT #{username},j.id,#{title,jdbcType=VARCHAR},#{description,jdbcType=VARCHAR}
        """ + VISIBLE + """
          AND j.id=#{job}
        ON DUPLICATE KEY UPDATE
          title=COALESCE(#{title,jdbcType=VARCHAR},reading_history_card.title),
          description=COALESCE(#{description,jdbcType=VARCHAR},reading_history_card.description)
        """)
    int edit(String username, String job, String title, String description);

    @Insert("""
        INSERT INTO reading_history_card(username,job_id,hidden)
        SELECT #{username},j.id,TRUE
        """ + VISIBLE + """
          AND j.id=#{job}
        ON DUPLICATE KEY UPDATE hidden=TRUE
        """)
    int hide(String username, String job);
}
