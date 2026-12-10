package org.javacam.reading;

import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

@Mapper
interface FigureMapper {
    record Task(long id, String documentId, String documentVersion, String figureId, String parserVersion,
                String status, String evidence, String result, String failure, String requestedBy) {}

    String COLUMNS = "id,document_id,document_version,figure_id,parser_version,status,evidence,result,failure,requested_by";

    @Select("SELECT " + COLUMNS + " FROM figure_analysis WHERE document_id=#{doc} AND document_version=#{version} " +
            "AND figure_id=#{figure} AND parser_version=#{parser}")
    Task find(String doc, String version, String figure, String parser);

    @Insert("""
        INSERT INTO figure_analysis(document_id,document_version,figure_id,parser_version,status,evidence,requested_by)
        VALUES(#{doc},#{version},#{figure},#{parser},'queued',#{evidence},#{requester})
        ON DUPLICATE KEY UPDATE requested_by=IF(status='failed',#{requester},requested_by),
            failure=IF(status='failed',NULL,failure), status=IF(status='failed','queued',status)
        """)
    void enqueue(String doc, String version, String figure, String parser, String evidence, String requester);

    @Update("""
        UPDATE figure_analysis SET evidence=#{evidence}, requested_by=#{requester}, status='queued', result=NULL, failure=NULL, lease_token=NULL
        WHERE id=#{id} AND evidence=CAST(#{previous} AS JSON)
        """)
    int replaceInput(long id, String previous, String evidence, String requester);

    @Select("SELECT " + COLUMNS + " FROM figure_analysis WHERE status='queued' OR " +
            "(status='running' AND updated_at < NOW() - INTERVAL 3 MINUTE) ORDER BY id LIMIT 1")
    Task next();

    @Update("""
        UPDATE figure_analysis SET status='running',lease_token=#{token} WHERE id=#{id}
        AND (status='queued' OR (status='running' AND updated_at < NOW() - INTERVAL 3 MINUTE))
        """)
    int claim(long id, String token);

    @Update("UPDATE figure_analysis SET status=#{status},result=#{result},failure=#{message},lease_token=NULL " +
            "WHERE id=#{id} AND lease_token=#{token}")
    int finish(long id, String token, String status, String result, String message);
}
