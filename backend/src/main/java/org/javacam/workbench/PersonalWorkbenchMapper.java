package org.javacam.workbench;

import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

@Mapper
interface PersonalWorkbenchMapper {
    record Summary(String id, String title, String sourceUrl, Instant createdAt, int topicCount, int paperCount,
                   String description, int attachmentCount) {}
    record Stored(String id, String title, String sourceUrl, Instant createdAt, int topicCount, int paperCount,
                  String mapData) {}
    record Attachment(String id, String name, String type, long size) {}

    String FIELDS = "id,title,source_url,created_at,topic_count,paper_count";

    @Select("""
        SELECT id,title,source_url,created_at,
             CASE WHEN paper_count=0 OR JSON_TYPE(map_data->'$.sourceTopics')='OBJECT'
                       OR map_data->>'$.topics[0].id' LIKE 'semantic-%'
                  THEN topic_count ELSE 0 END AS topic_count,
             paper_count,COALESCE(map_data->>'$.description','') AS description,
             COALESCE(CAST(map_data->>'$.attachmentCount' AS UNSIGNED),0) AS attachment_count
        FROM personal_workbench WHERE username=#{username} ORDER BY created_at DESC,id DESC
        """)
    List<Summary> list(String username);

    @Select("SELECT " + FIELDS + ",map_data FROM personal_workbench WHERE username=#{username} AND id=#{id}")
    Stored read(String username, String id);

    @Select("SELECT " + FIELDS + ",map_data FROM personal_workbench WHERE username=#{username} AND id=#{id} FOR UPDATE")
    Stored lock(String username, String id);

    @Update("""
        UPDATE personal_workbench SET topic_count=#{topicCount},map_data=#{mapData}
        WHERE username=#{username} AND id=#{id}
        """)
    int replaceDirectory(String username, String id, int topicCount, String mapData);

    @Update("""
        UPDATE personal_workbench SET title=#{title},map_data=JSON_SET(map_data,'$.description',#{description})
        WHERE username=#{username} AND id=#{id}
        """)
    int edit(String username, String id, String title, String description);

    @Insert("""
        INSERT INTO personal_workbench(id,username,title,source_url,created_at,topic_count,paper_count,map_data)
        VALUES(#{item.id},#{username},#{item.title},#{item.sourceUrl},#{item.createdAt},
               #{item.topicCount},#{item.paperCount},#{item.mapData})
        """)
    void create(String username, Stored item);

    @Insert("""
        INSERT INTO personal_workbench_attachment(workbench_id,id,position_index,name,media_type,byte_count,content)
        VALUES(#{workbenchId},#{item.id},#{position},#{item.name},#{item.type},#{item.size},#{bytes})
        """)
    void attach(String workbenchId, int position, Attachment item, byte[] bytes);

    @Select("""
        SELECT a.id,a.name,a.media_type AS type,a.byte_count AS size
        FROM personal_workbench_attachment a JOIN personal_workbench w ON w.id=a.workbench_id
        WHERE w.username=#{username} AND w.id=#{id} ORDER BY a.position_index
        """)
    List<Attachment> attachments(String username, String id);

    @Delete("DELETE FROM personal_workbench WHERE username=#{username} AND id=#{id}")
    int delete(String username, String id);
}
