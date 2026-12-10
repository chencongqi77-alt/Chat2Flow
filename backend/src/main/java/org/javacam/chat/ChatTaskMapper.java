package org.javacam.chat;

import java.util.List;
import org.apache.ibatis.annotations.*;
import org.javacam.chat.ChatMapper.ImageFile;
import org.javacam.chat.ChatMapper.Turn;
import static org.javacam.chat.ChatMapper.TURN;

@Mapper
interface ChatTaskMapper {
    record Task(long seq, long chat, String job, String version, String username) {}

    @Select("SELECT " + TURN + " FROM survey_chat_turn WHERE seq=#{seq}")
    Turn bySequence(long seq);

    @Select("SELECT name,mime_type,image FROM survey_chat_image WHERE turn_seq=#{turn} ORDER BY position_in_turn LIMIT #{limit}")
    List<ImageFile> files(long turn, int limit);

    @Select("SELECT " + TURN + " FROM survey_chat_turn WHERE chat_seq=#{chat} AND seq < #{seq} AND status='ready' ORDER BY seq DESC LIMIT 6")
    List<Turn> history(long chat, long seq);

    // The lease outlasts the worker HTTP deadline. Only the holder may publish a reply.
    String ELIGIBLE = "(status='queued' OR (status='running' AND leased_at < NOW() - INTERVAL 9 MINUTE))";
    @Select("SELECT t.seq,t.chat_seq,c.job_id,c.document_version,c.username FROM survey_chat_turn t JOIN survey_chat c ON c.seq=t.chat_seq " +
            "WHERE " + ELIGIBLE + " ORDER BY t.seq LIMIT 1")
    Task next();

    @Update("UPDATE survey_chat_turn SET status='running',lease_token=#{lease},leased_at=NOW() WHERE seq=#{seq} AND " + ELIGIBLE)
    int claim(long seq, String lease);

    @Update("UPDATE survey_chat_turn SET status='queued',lease_token=NULL,leased_at=NULL WHERE seq=#{seq} AND lease_token=#{lease}")
    void release(long seq, String lease);

    @Update("""
        UPDATE survey_chat_turn SET status=#{status},answer=#{answer},sources=#{sources},failure=#{failure},
        finished_at=CURRENT_TIMESTAMP(6),lease_token=NULL,leased_at=NULL WHERE seq=#{seq} AND lease_token=#{lease}
        """)
    int finish(long seq, String lease, String status, String answer, String sources, String failure);
}
