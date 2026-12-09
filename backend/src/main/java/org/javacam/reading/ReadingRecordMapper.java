package org.javacam.reading;

import java.util.Map;
import org.apache.ibatis.annotations.*;

@Mapper
interface ReadingRecordMapper {
    @Select("""
        SELECT physical_page AS page,note,document_version AS documentVersion FROM reading_record
        WHERE username=#{username} AND job_id=#{job} AND document_version=#{version}
        """)
    Map<String,Object> read(String username,String job,String version);
    @Select("""
        SELECT physical_page AS page,note,document_version AS documentVersion FROM reading_record
        WHERE username=#{username} AND job_id=#{job}
        ORDER BY updated_at DESC, document_version LIMIT 1
        """)
    Map<String,Object> latestRecord(String username,String job);
    @Insert("""
        INSERT INTO reading_record(username,job_id,document_version,physical_page,note)
        VALUES(#{username},#{job},#{version},#{page},#{note}) ON DUPLICATE KEY UPDATE
        physical_page=VALUES(physical_page),note=VALUES(note)
        """)
    void save(String username,String job,String version,int page,String note);
}
