package org.javacam.account;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.core.userdetails.*;

@Configuration(proxyBeanMethods=false)
class AccountAuthentication {
    @Bean UserDetailsService accounts(AccountMapper mapper) {
        return name -> {
            String hash = mapper.passwordHash(name);
            if (hash == null) throw new UsernameNotFoundException("账号或密码错误");
            return User.withUsername(name).password(hash).roles("READER").build();
        };
    }
}
