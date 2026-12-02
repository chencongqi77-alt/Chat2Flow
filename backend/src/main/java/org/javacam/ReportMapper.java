package org.javacam;

import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

@Mapper
interface ReportMapper {
    record Summary(String id, String topic, String intent, String status, Instant createdAt, String error) {}
    record Stored(String id, String topic, String intent, String status, Instant createdAt, String error,
                  String version, String result) {}
    record Task(long sequenceId, String job, String version, String topic, String intent) {}

    String METADATA = "id,topic,intent,status,created_at,failure";
    String OWNER = " FROM topic_report WHERE username=#{username} AND job_id=#{job}";

    @Select("SELECT " + METADATA + OWNER + " ORDER BY sequence_id DESC")
    List<Summary> list(String username, String job);

    @Select("SELECT " + METADATA + ",document_version,result" + OWNER + " AND id=#{id}")
    Stored read(String username, String job, String id);

    @Insert("""
        INSERT INTO topic_report(username,job_id,id,document_version,topic,intent,status)
        VALUES(#{username},#{job},#{id},#{version},#{topic},#{intent},'queued')
        ON DUPLICATE KEY UPDATE id=id
        """)
    void enqueue(String username, String job, String id, String version, String topic, String intent);

    // The lease outlasts the HTTP deadline. A restarted backend can reclaim interrupted work.
    String ELIGIBLE = "(status='queued' OR (status='running' AND updated_at < NOW() - INTERVAL 21 MINUTE))";

    @Select("SELECT sequence_id,job_id,document_version,topic,intent FROM topic_report WHERE " +
            ELIGIBLE + " ORDER BY sequence_id LIMIT 1")
    Task next();

    @Update("UPDATE topic_report SET status='running',lease_token=#{token},updated_at=CURRENT_TIMESTAMP " +
            "WHERE sequence_id=#{sequence} AND " + ELIGIBLE)
    int claim(long sequence, String token);

    @Update("UPDATE topic_report SET status='queued',lease_token=NULL WHERE sequence_id=#{sequence} AND lease_token=#{token}")
    void release(long sequence, String token);

    @Update("UPDATE topic_report SET status=#{status},result=#{result},failure=#{error},lease_token=NULL " +
            "WHERE sequence_id=#{sequence} AND lease_token=#{token}")
    int finish(long sequence, String token, String status, String result, String error);
}
