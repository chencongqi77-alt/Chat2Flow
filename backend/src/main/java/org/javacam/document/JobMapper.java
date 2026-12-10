package org.javacam.document;

import java.util.*;
import org.apache.ibatis.annotations.*;

@Mapper
public interface JobMapper {
    record Scope(String owner, String paperId) {}

    @Insert("""
        INSERT INTO library_job(id,owner_key,filename,document_version,status,stage)
        VALUES(#{id},#{owner},#{filename},#{version},'queued','queued')
        """)
    void createUpload(String id,String owner,String filename,String version);
    @Select("SELECT username FROM library_user WHERE username=#{name} FOR UPDATE")
    String lockUploadOwner(String name);

    @Select("SELECT COUNT(*) FROM library_job WHERE owner_key=#{owner} AND status IN ('queued','running','retrying')")
    int pendingForOwner(String owner);

    @Select("SELECT owner_key FROM library_job WHERE id=#{id}")
    String owner(String id);
    @Select("SELECT owner_key AS owner, paper_id AS paperId FROM library_job WHERE id=#{id}")
    Scope scope(String id);
    @Update("UPDATE library_job SET owner_key=#{newOwner} WHERE id=#{id} AND owner_key=#{guest}")
    void claimGuestUpload(String id, String guest, String newOwner);
    @Select("SELECT id,owner_key AS owner FROM library_job WHERE owner_key IS NOT NULL")
    List<Map<String,String>> privateJobs();
    @Select("SELECT id,document_version FROM library_job WHERE dispatched=0 AND updated_at < NOW() - INTERVAL 3 SECOND ORDER BY updated_at LIMIT 8")
    List<JobRegistry.Pending> pending();
    @Update("UPDATE library_job SET updated_at=CURRENT_TIMESTAMP,stage='storage' WHERE id=#{id} AND dispatched=0")
    void deferUpload(String id);
    @Select("SELECT id FROM library_job WHERE dispatched=1 AND status IN ('queued','running') ORDER BY updated_at,id LIMIT 32")
    List<String> processing();
    @Select("""
        SELECT j.id FROM library_job j WHERE j.dispatched=1 AND j.status IN ('queued','running')
        AND NOT EXISTS (SELECT 1 FROM processing_task t WHERE t.document_id=j.id AND t.operation IN ('parse','summary'))
        ORDER BY j.updated_at,j.id LIMIT 32
        """)
    List<String> legacyProcessing();
    @Update("""
        UPDATE library_job SET status=#{status},stage=#{stage},updated_at=CURRENT_TIMESTAMP
        WHERE id=#{id} AND dispatched=1 AND status IN ('queued','running')
        """)
    void syncProgress(String id,String status,String stage);
    @Select("SELECT filename,document_version AS document_version FROM library_job WHERE id=#{id} AND dispatched=0 AND owner_key IS NOT NULL")
    Map<String,String> pendingUpload(String id);
    @Update("UPDATE library_job SET dispatched=1 WHERE id=#{id}")
    void dispatched(String id);
    @Insert("""
        INSERT INTO library_job(id,filename,paper_id,status,stage,dispatched)
        VALUES(#{id},#{filename},#{paper},#{status},#{stage},1)
        ON DUPLICATE KEY UPDATE status=VALUES(status), stage=VALUES(stage)
        """)
    void observe(String id,String filename,String paper,String status,String stage);
}
