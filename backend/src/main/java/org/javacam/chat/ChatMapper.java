package org.javacam.chat;

import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.*;

@Mapper
interface ChatMapper {
    record Summary(String id, String title, Instant createdAt, Instant updatedAt) {}
    record Chat(long seq, String id, String version, String title, Instant createdAt, Instant updatedAt) {}
    record Turn(long seq, String id, String hash, String prompt, String skill, String sectionIds, String status,
                String answer, String sources, String error, Instant createdAt, Instant finishedAt) {}
    record ImageInfo(long turn, String id, String name, String mimeType) {}
    record ImageFile(String name, String mimeType, byte[] bytes) {}
    record Latest(String version, String turnId, String status) {}
    String OWNER = " FROM survey_chat WHERE username=#{user} AND job_id=#{job}";
    String CHAT = "SELECT seq,id,document_version,title,created_at,updated_at" + OWNER + " AND id=#{id}";
    String TURN = "seq,id,request_hash,prompt,skill,section_ids,status,answer,sources,failure,created_at,finished_at";

    @Select("SELECT id,title,created_at,updated_at" + OWNER + " ORDER BY updated_at DESC,seq DESC")
    List<Summary> list(String user, String job);

    @Select(CHAT)
    Chat chat(String user, String job, String id);

    @Select(CHAT + " FOR UPDATE")
    Chat lock(String user, String job, String id);

    @Insert("""
        INSERT INTO survey_chat(username,job_id,id,document_version,title) VALUES(#{user},#{job},#{id},#{version},#{title})
        ON DUPLICATE KEY UPDATE id=id
        """)
    void create(String user, String job, String id, String version, String title);

    @Update("UPDATE survey_chat SET title=#{title} WHERE seq=#{chat}")
    void rename(long chat, String title);

    @Update("UPDATE survey_chat SET updated_at=CURRENT_TIMESTAMP(6) WHERE seq=#{chat}")
    void touch(long chat);

    @Select("SELECT " + TURN + " FROM survey_chat_turn WHERE chat_seq=#{chat} ORDER BY seq")
    List<Turn> turns(long chat);

    @Select("""
        SELECT c.document_version, t.id, t.status FROM survey_chat c
        LEFT JOIN LATERAL (
            SELECT id,status FROM survey_chat_turn FORCE INDEX(chat_recent) WHERE chat_seq=c.seq ORDER BY seq DESC LIMIT 1) t ON TRUE
        WHERE c.username=#{user} AND c.job_id=#{job} AND c.id=#{id}
        """)
    Latest latest(String user, String job, String id);

    @Select("SELECT " + TURN + " FROM survey_chat_turn FORCE INDEX(chat_recent) WHERE chat_seq=#{chat} AND seq > #{cursor} ORDER BY seq LIMIT #{limit}")
    List<Turn> after(long chat, long cursor, int limit);

    @Select("SELECT " + TURN + " FROM survey_chat_turn FORCE INDEX(chat_recent) WHERE chat_seq=#{chat} AND seq < #{cursor} ORDER BY seq DESC LIMIT #{limit}")
    List<Turn> before(long chat, long cursor, int limit);

    @Select("SELECT " + TURN + " FROM survey_chat_turn WHERE chat_seq=#{chat} AND id=#{id}")
    Turn turn(long chat, String id);

    @Select("SELECT COUNT(*) FROM survey_chat_turn WHERE chat_seq=#{chat} AND status IN ('queued','running')")
    int active(long chat);

    @Insert("""
        INSERT INTO survey_chat_turn(chat_seq,id,request_hash,prompt,skill,section_ids,status)
        VALUES(#{chat},#{id},#{hash},#{prompt},#{skill},#{sections},'queued')
        """)
    void append(long chat, String id, String hash, String prompt, String skill, String sections);

    @Insert("""
        INSERT INTO survey_chat_image(id,turn_seq,position_in_turn,name,mime_type,image)
        VALUES(#{id},#{turn},#{position},#{name},#{mime},#{bytes})
        """)
    void image(String id, long turn, int position, String name, String mime, byte[] bytes);

    @Select("""
        SELECT i.turn_seq,i.id,i.name,i.mime_type FROM survey_chat_image i JOIN survey_chat_turn t ON t.seq=i.turn_seq
        WHERE t.chat_seq=#{chat} AND t.seq BETWEEN #{first} AND #{last} ORDER BY i.turn_seq,i.position_in_turn
        """)
    List<ImageInfo> images(long chat, long first, long last);

    @Select("""
        SELECT i.name,i.mime_type,i.image FROM survey_chat_image i
        JOIN survey_chat_turn t ON t.seq=i.turn_seq JOIN survey_chat c ON c.seq=t.chat_seq
        WHERE c.username=#{user} AND c.job_id=#{job} AND c.id=#{chat} AND i.id=#{image}
        """)
    ImageFile download(String user, String job, String chat, String image);


}
